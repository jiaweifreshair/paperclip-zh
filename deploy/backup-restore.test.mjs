import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  buildPgEnvFromUrl,
  createEncryptedSnapshot,
  encryptBundle,
  restoreToBlankHost,
  sha256Buffer,
} from "./backup-restore.mjs";

const execFileAsync = promisify(execFile);
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_SCRIPT = path.join(THIS_DIR, "backup-restore.mjs");

test("Stage 1: encrypted v2 binary backup survives total loss of original host and restores cleanly to blank host", async () => {
  const work = await mkdtemp(path.join(os.tmpdir(), "zhimai-stage1-"));
  try {
    const originalHostBackupDir = path.join(work, "old-host-backups");
    const offsiteVaultDir = path.join(work, "offsite-vault");
    const blankMachineDir = path.join(work, "blank-new-host");
    const assetsSrcDir = path.join(work, "company-assets");

    await mkdir(path.join(assetsSrcDir, "skills/haohu-returns"), { recursive: true });
    await writeFile(
      path.join(assetsSrcDir, "skills/haohu-returns/SKILL.md"),
      "# Returns Skill\n核销规则 v1\n",
    );
    // Valid filename containing `..` inside its basename must NOT be falsely rejected!
    await writeFile(path.join(assetsSrcDir, "v1..v2-changelog.md"), "upgrade notes\n");
    await writeFile(
      path.join(assetsSrcDir, "catalog.json"),
      JSON.stringify({ scenes: ["admit", "creative", "live", "return", "trade"] }),
    );

    // Simulate `/paperclip` data volume containing secrets master.key + LLM Wiki markdown!
    const paperclipVolDir = path.join(work, "paperclip-vol");
    await mkdir(path.join(paperclipVolDir, "secrets"), { recursive: true });
    await mkdir(path.join(paperclipVolDir, "wiki/default/wiki"), { recursive: true });
    const fakeMasterKey = randomBytes(32).toString("base64");
    await writeFile(path.join(paperclipVolDir, "secrets/master.key"), fakeMasterKey, { mode: 0o600 });
    await writeFile(
      path.join(paperclipVolDir, "wiki/default/wiki/index.md"),
      "# Company LLM Wiki Index\n- [[refund-policy]]\n",
    );

    const masterKey = randomBytes(32).toString("hex");
    const pgState = {
      companies: [{ id: "c-1", name: "三尾鱼" }],
      agents: [{ id: "a-1", role: "finance" }],
      flowCases: [{ id: "fc-1", state: "done" }],
      decisionMemories: [{ id: "m-1", summary: "退款核销先核渠道终态" }],
    };
    const mongoState = { legacyDocs: [{ id: "d-1", title: "发货规范" }] };

    const snap = await createEncryptedSnapshot({
      outDir: originalHostBackupDir,
      offsiteDir: offsiteVaultDir,
      masterKey,
      pgSnapshot: pgState,
      mongoSnapshot: mongoState,
      assetsDir: assetsSrcDir,
      paperclipDir: paperclipVolDir,
    });
    assert.equal(snap.manifest.schema, "zhimai-org-backup/v2");
    assert.equal(snap.manifest.digests.hasSecretsMasterKey, true);
    assert.equal(snap.manifest.digests.paperclipDataCount, 2);

    await rm(originalHostBackupDir, { recursive: true, force: true });
    await rm(assetsSrcDir, { recursive: true, force: true });
    await rm(paperclipVolDir, { recursive: true, force: true });

    const restoredPaperclipVol = path.join(blankMachineDir, "paperclip-restored");
    const restored = await restoreToBlankHost({
      manifestPath: snap.offsiteManifestPath,
      targetDir: blankMachineDir,
      paperclipTargetDir: restoredPaperclipVol,
      masterKey,
    });

    assert.equal(restored.snapshotId, snap.snapshotId);
    assert.equal(restored.restoredAssetsCount, 3);
    assert.equal(restored.restoredPaperclipCount, 2);
    assert.equal(restored.hasSecretsMasterKey, true);
    assert.equal(
      await readFile(path.join(restoredPaperclipVol, "secrets/master.key"), "utf8"),
      fakeMasterKey,
    );
    assert.match(
      await readFile(path.join(restoredPaperclipVol, "wiki/default/wiki/index.md"), "utf8"),
      /Company LLM Wiki Index/,
    );
    assert.deepEqual(JSON.parse(await readFile(restored.restoredPgPath, "utf8")), pgState);
    assert.deepEqual(JSON.parse(await readFile(restored.restoredMongoPath, "utf8")), mongoState);
    assert.match(
      await readFile(path.join(blankMachineDir, "assets/skills/haohu-returns/SKILL.md"), "utf8"),
      /核销规则 v1/,
    );
    assert.equal(
      await readFile(path.join(blankMachineDir, "assets/v1..v2-changelog.md"), "utf8"),
      "upgrade notes\n",
    );

    const wrongKey = randomBytes(32).toString("hex");
    await assert.rejects(() =>
      restoreToBlankHost({
        manifestPath: snap.offsiteManifestPath,
        targetDir: path.join(work, "blank-bad-key"),
        masterKey: wrongKey,
      }),
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test("Stage 1 security: rejects archiveFile traversal, backslash/symlink zip-slip, and works via CLI on non-ASCII paths", async () => {
  const work = await mkdtemp(path.join(os.tmpdir(), "zhimai-stage1-sec-"));
  try {
    const masterKey = randomBytes(32).toString("hex");
    const assetsDir = path.join(work, "assets-in");
    await mkdir(assetsDir, { recursive: true });
    await writeFile(path.join(assetsDir, "readme.md"), "safe content");

    // 1. CLI entrypoint must execute cleanly from non-ASCII workspace paths (e.g. `/三尾鱼/智能组织/`).
    const cliOut = path.join(work, "cli-out");
    const cliOffsite = path.join(work, "cli-offsite");
    const { stdout: backupStdout } = await execFileAsync(
      process.execPath,
      [CLI_SCRIPT, "backup", "--out", cliOut, "--offsite", cliOffsite, "--assets", assetsDir],
      { env: { ...process.env, ZHIMAI_BACKUP_KEY: masterKey } },
    );
    const backupRes = JSON.parse(backupStdout);
    assert.equal(backupRes.ok, true);
    assert.ok(backupRes.offsite);

    const cliRestored = path.join(work, "cli-restored");
    const { stdout: restoreStdout } = await execFileAsync(
      process.execPath,
      [CLI_SCRIPT, "restore", "--manifest", backupRes.offsite, "--target", cliRestored],
      { env: { ...process.env, ZHIMAI_BACKUP_KEY: masterKey } },
    );
    const restoreRes = JSON.parse(restoreStdout);
    assert.equal(restoreRes.ok, true);
    assert.equal(restoreRes.restoredAssetsCount, 1);

    // 2. Reject `archiveFile` path traversal (`../../etc/passwd`).
    const badManifestPath = path.join(work, "bad-archive.manifest.json");
    const origManifest = JSON.parse(await readFile(backupRes.offsite, "utf8"));
    await writeFile(
      badManifestPath,
      JSON.stringify({ ...origManifest, archiveFile: "../outside.enc" }),
    );
    await assert.rejects(
      () =>
        restoreToBlankHost({
          manifestPath: badManifestPath,
          targetDir: path.join(work, "t1"),
          masterKey,
        }),
      /Unsafe archiveFile path/,
    );

    // 3. Reject backslash / Windows-drive asset traversal in crafted v1 payload.
    const evilBuf = Buffer.from("pwned");
    const evilPayload = Buffer.from(
      JSON.stringify({
        schema: "zhimai-org-backup/v1",
        snapshotId: "evil-1",
        createdAt: new Date().toISOString(),
        postgres: null,
        mongo: null,
        assets: [{ rel: "sub\\..\\escape.txt", sha256: sha256Buffer(evilBuf), base64: evilBuf.toString("base64") }],
      }),
    );
    const { ciphertext, envelope } = encryptBundle(evilPayload, masterKey);
    await writeFile(path.join(work, "evil-1.enc"), ciphertext);
    const evilManifestPath = path.join(work, "evil-1.manifest.json");
    await writeFile(
      evilManifestPath,
      JSON.stringify({
        schema: "zhimai-org-backup/v1",
        snapshotId: "evil-1",
        archiveFile: "evil-1.enc",
        archiveBytes: ciphertext.byteLength,
        archiveSha256: sha256Buffer(ciphertext),
        digests: { postgres: null, mongo: null, assetCount: 1, assetsTreeSha256: "" },
        envelope,
      }),
    );
    await assert.rejects(
      () =>
        restoreToBlankHost({
          manifestPath: evilManifestPath,
          targetDir: path.join(work, "t2"),
          masterKey,
        }),
      /Unsafe asset path/,
    );

    // 4. Reject restoring through a pre-existing symlink inside targetDir/assets!
    const symlinkTarget = path.join(work, "sym-restore");
    const outsideDir = path.join(work, "outside-escape");
    await mkdir(path.join(symlinkTarget, "assets"), { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await symlink(path.join(outsideDir, "readme.md"), path.join(symlinkTarget, "assets/readme.md"));
    await assert.rejects(
      () =>
        restoreToBlankHost({
          manifestPath: backupRes.offsite,
          targetDir: symlinkTarget,
          masterKey,
        }),
      /symlinked path/i,
    );
    // 5. P1-5 & P2-2 regressions: PG env pollution stripping, empty DB rejection, strict CLI parseArgs, symlinked root dir, and master.key validation.
    const prevHost = process.env.PGHOST;
    process.env.PGHOST = "ambient-evil-host";
    try {
      const env = buildPgEnvFromUrl("postgresql://paperclip:pw@127.0.0.1:5432/zhimai_org");
      assert.equal(env.PGHOST, "127.0.0.1");
      assert.equal(env.PGDATABASE, "zhimai_org");
      assert.throws(() => buildPgEnvFromUrl("postgresql://paperclip@127.0.0.1:5432/"), /explicit database name/);
      assert.throws(() => buildPgEnvFromUrl("http://127.0.0.1:5432/zhimai"), /Unsupported PostgreSQL URL protocol/);
    } finally {
      if (prevHost === undefined) delete process.env.PGHOST;
      else process.env.PGHOST = prevHost;
    }

    // Strict CLI flag parsing must reject missing value before `--apply-pg` instead of executing pg_restore.
    await assert.rejects(() =>
      execFileAsync(
        process.execPath,
        [CLI_SCRIPT, "restore", "--manifest", backupRes.offsite, "--target", "--apply-pg"],
        { env: { ...process.env, ZHIMAI_BACKUP_KEY: masterKey, DATABASE_URL: "postgresql://u@127.0.0.1:1/db" } },
      ),
    );

    // Symlinked targetDir root must be rejected on restore.
    const symlinkRootTarget = path.join(work, "symlink-root");
    await symlink(work, symlinkRootTarget);
    await assert.rejects(
      () =>
        restoreToBlankHost({
          manifestPath: backupRes.offsite,
          targetDir: symlinkRootTarget,
          masterKey,
        }),
      /symlinked/,
    );

    // Unrelated 0-byte `wiki/master.key` must NOT set `hasSecretsMasterKey: true`.
    const decoyVol = path.join(work, "decoy-paperclip-vol");
    await mkdir(path.join(decoyVol, "wiki"), { recursive: true });
    await writeFile(path.join(decoyVol, "wiki/master.key"), "");
    const decoySnap = await createEncryptedSnapshot({
      outDir: path.join(work, "decoy-out"),
      masterKey,
      paperclipDir: decoyVol,
    });
    assert.equal(decoySnap.manifest.digests.hasSecretsMasterKey, false);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
