#!/usr/bin/env node
/**
 * Stage 1: Portable, cross-platform (Linux/macOS/Docker) encrypted backup & blank-host restore.
 *
 * Security & durability properties:
 * - Zero macOS lock-in (no Keychain AssetKey.m, no FileVault diskutil, no /private/tmp).
 * - Self-contained offsite manifest: wrapped AES-256-GCM key envelope + SHA-256 digests travel
 *   WITH the encrypted archive so losing the original machine NEVER bricks recovery.
 * - Binary length-prefixed framing (`zhimai-org-backup/v2`) avoids V8 string length crashes
 *   on large DB dumps while remaining backwards-compatible with `v1` restores.
 * - Captures PostgreSQL + optional MongoDB + `/paperclip` data volume (including
 *   `secrets/master.key` and `plugin-llm-wiki` local Markdown folders) + company Skills/Catalog.
 * - Optional `--apply-pg` automatically runs `pg_restore` onto a blank host via env vars
 *   (zero secrets on subprocess `argv`).
 * - Strict path traversal & symlink checks on `manifest.archiveFile` and every restored file.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from "node:crypto";
import { execFile } from "node:child_process";
import { parseArgs, promisify } from "node:util";
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const execFileAsync = promisify(execFile);
const BINARY_MAGIC = Buffer.from("ZMBK02\0\0", "ascii");
const SKIP_DIR_NAMES = new Set(["node_modules", ".git", ".cache"]);

export function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function deriveWrappingKey(passphraseOrHex, salt) {
  if (/^[0-9a-f]{64}$/i.test(passphraseOrHex)) {
    return Buffer.from(passphraseOrHex, "hex");
  }
  return scryptSync(passphraseOrHex, salt, 32);
}

export function encryptBundle(plaintextBuf, masterKey) {
  const dek = randomBytes(32);
  const dataIv = randomBytes(12);
  const dataCipher = createCipheriv("aes-256-gcm", dek, dataIv);
  const ciphertext = Buffer.concat([dataCipher.update(plaintextBuf), dataCipher.final()]);
  const dataTag = dataCipher.getAuthTag();

  const salt = randomBytes(16);
  const kek = deriveWrappingKey(masterKey, salt);
  const wrapIv = randomBytes(12);
  const wrapCipher = createCipheriv("aes-256-gcm", kek, wrapIv);
  const wrappedDek = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()]);
  const wrapTag = wrapCipher.getAuthTag();

  return {
    ciphertext,
    envelope: {
      algorithm: "aes-256-gcm",
      dataIv: dataIv.toString("base64"),
      dataTag: dataTag.toString("base64"),
      kdf: /^[0-9a-f]{64}$/i.test(masterKey) ? "raw-hex-256" : "scrypt",
      salt: salt.toString("base64"),
      wrapIv: wrapIv.toString("base64"),
      wrapTag: wrapTag.toString("base64"),
      wrappedDek: wrappedDek.toString("base64"),
    },
  };
}

export function decryptBundle(ciphertext, envelope, masterKey) {
  const salt = Buffer.from(envelope.salt, "base64");
  const kek = deriveWrappingKey(masterKey, salt);
  const wrapDecipher = createDecipheriv(
    "aes-256-gcm",
    kek,
    Buffer.from(envelope.wrapIv, "base64"),
  );
  wrapDecipher.setAuthTag(Buffer.from(envelope.wrapTag, "base64"));
  const dek = Buffer.concat([
    wrapDecipher.update(Buffer.from(envelope.wrappedDek, "base64")),
    wrapDecipher.final(),
  ]);

  const dataDecipher = createDecipheriv(
    "aes-256-gcm",
    dek,
    Buffer.from(envelope.dataIv, "base64"),
  );
  dataDecipher.setAuthTag(Buffer.from(envelope.dataTag, "base64"));
  return Buffer.concat([dataDecipher.update(ciphertext), dataDecipher.final()]);
}

function assertSafeSingleFilename(name, label) {
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0") ||
    path.basename(name) !== name
  ) {
    throw new Error(`Unsafe ${label} path in backup manifest: ${String(name)}`);
  }
}

function resolveSafeAssetPath(rootDir, relPath) {
  if (
    typeof relPath !== "string" ||
    relPath.length === 0 ||
    relPath.includes("\0") ||
    relPath.includes("\\") ||
    relPath.startsWith("/") ||
    /^[A-Za-z]:/.test(relPath)
  ) {
    throw new Error(`Unsafe asset path in backup: ${String(relPath)}`);
  }
  const segments = relPath.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new Error(`Unsafe asset path in backup: ${relPath}`);
  }
  const resolvedRoot = path.resolve(rootDir);
  const dest = path.resolve(resolvedRoot, ...segments);
  const relative = path.relative(resolvedRoot, dest);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Unsafe asset path in backup: ${relPath}`);
  }
  return dest;
}

async function assertPathNotSymlink(targetPath, label) {
  try {
    const info = await lstat(targetPath);
    if (info.isSymbolicLink()) {
      throw new Error(`Refusing to restore through symlinked ${label}: ${targetPath}`);
    }
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return;
    }
    throw err;
  }
}

async function assertNoSymlinkInHierarchy(rootDir, destPath) {
  const resolvedRoot = path.resolve(rootDir);
  await assertPathNotSymlink(resolvedRoot, "root directory");
  const rel = path.relative(resolvedRoot, destPath);
  const parts = rel.split(path.sep).filter(Boolean);
  let cursor = resolvedRoot;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    try {
      const info = await lstat(cursor);
      if (info.isSymbolicLink()) {
        throw new Error(`Refusing to restore through symlinked path: ${rel}`);
      }
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        break;
      }
      throw err;
    }
  }
}

async function writeFileAtomic0600(destPath, data) {
  await assertPathNotSymlink(destPath, "output file");
  const tmpPath = `${destPath}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(tmpPath, data, { mode: 0o600, flag: "wx" });
    await rename(tmpPath, destPath);
  } catch (err) {
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
}

const AMBIENT_PG_ENV_KEYS = [
  "PGHOST",
  "PGHOSTADDR",
  "PGPORT",
  "PGUSER",
  "PGPASSWORD",
  "PGDATABASE",
  "PGSSLMODE",
  "PGSERVICE",
  "PGSERVICEFILE",
  "PGPASSFILE",
  "PGOPTIONS",
  "PGSSLROOTCERT",
  "PGSSLCERT",
  "PGSSLKEY",
  "PGAPPNAME",
];

export function buildPgEnvFromUrl(pgUrl) {
  const parsed = new URL(pgUrl);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`Unsupported PostgreSQL URL protocol: ${parsed.protocol}`);
  }
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, "")).trim();
  if (!dbName) {
    throw new Error("PostgreSQL URL must specify an explicit database name (refusing implicit default).");
  }
  const env = { ...process.env };
  for (const key of AMBIENT_PG_ENV_KEYS) {
    delete env[key];
  }
  const hostFromQuery = parsed.searchParams.get("host");
  if (hostFromQuery) env.PGHOST = hostFromQuery;
  else if (parsed.hostname) env.PGHOST = parsed.hostname;
  if (parsed.port) env.PGPORT = parsed.port;
  if (parsed.username) env.PGUSER = decodeURIComponent(parsed.username);
  if (parsed.password) env.PGPASSWORD = decodeURIComponent(parsed.password);
  env.PGDATABASE = dbName;
  const sslMode = parsed.searchParams.get("sslmode");
  if (sslMode) env.PGSSLMODE = sslMode;
  return env;
}

async function runPgDumpSafe(pgUrl, pgDumpBin = "pg_dump") {
  const dumpPath = path.join(os.tmpdir(), `zm-pgdump-${randomBytes(8).toString("hex")}.dump`);
  try {
    const env = buildPgEnvFromUrl(pgUrl);
    await execFileAsync(pgDumpBin, ["-Fc", "--no-acl", "--no-owner", "-f", dumpPath], {
      env,
      maxBuffer: 16 * 1024 * 1024,
    });
    return await readFile(dumpPath);
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? err.code : "unknown";
    throw new Error(`pg_dump failed (code=${String(code)}; credentials redacted)`);
  } finally {
    await unlink(dumpPath).catch(() => {});
  }
}

async function runPgRestoreSafe(pgUrl, dumpPath, pgRestoreBin = "pg_restore") {
  try {
    const env = buildPgEnvFromUrl(pgUrl);
    await execFileAsync(
      pgRestoreBin,
      [
        "--clean",
        "--if-exists",
        "--single-transaction",
        "--no-owner",
        "--no-acl",
        "-d",
        env.PGDATABASE,
        path.resolve(dumpPath),
      ],
      {
        env,
        maxBuffer: 64 * 1024 * 1024,
      },
    );
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? err.code : "unknown";
    throw new Error(`pg_restore failed (code=${String(code)}; credentials redacted)`);
  }
}

async function runMongoDumpSafe(mongoUri) {
  const cfgPath = path.join(os.tmpdir(), `zm-mongodump-${randomBytes(8).toString("hex")}.yaml`);
  const dumpPath = path.join(os.tmpdir(), `zm-mongodump-${randomBytes(8).toString("hex")}.archive.gz`);
  const safeYaml = `uri: ${JSON.stringify(mongoUri)}\n`;
  await writeFile(cfgPath, safeYaml, { mode: 0o600, flag: "wx" });
  try {
    await execFileAsync(
      "mongodump",
      ["--quiet", `--config=${cfgPath}`, `--archive=${dumpPath}`, "--gzip"],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    return await readFile(dumpPath);
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? err.code : "unknown";
    throw new Error(`mongodump failed (code=${String(code)}; credentials redacted)`);
  } finally {
    await unlink(cfgPath).catch(() => {});
    await unlink(dumpPath).catch(() => {});
  }
}

async function runMongoRestoreSafe(mongoUri, archivePath, mongoRestoreBin = "mongorestore") {
  const cfgPath = path.join(os.tmpdir(), `zm-mongorestore-${randomBytes(8).toString("hex")}.yaml`);
  const safeYaml = `uri: ${JSON.stringify(mongoUri)}\n`;
  await writeFile(cfgPath, safeYaml, { mode: 0o600, flag: "wx" });
  try {
    await execFileAsync(
      mongoRestoreBin,
      ["--quiet", `--config=${cfgPath}`, `--archive=${path.resolve(archivePath)}`, "--gzip", "--drop"],
      { maxBuffer: 32 * 1024 * 1024 },
    );
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? err.code : "unknown";
    throw new Error(`mongorestore failed (code=${String(code)}; credentials redacted)`);
  } finally {
    await unlink(cfgPath).catch(() => {});
  }
}

async function collectFilesRecursive(rootDir, baseRel = "", warnings = []) {
  const entries = await readdir(rootDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = baseRel ? `${baseRel}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) {
      if (/(?:^|\/)secrets(?:\/|$)/.test(rel)) {
        warnings.push(`Skipped symlinked secret entry during backup: ${rel}`);
      }
      continue;
    }
    if (entry.isDirectory() && SKIP_DIR_NAMES.has(entry.name)) continue;
    const abs = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFilesRecursive(abs, rel, warnings)));
    } else if (entry.isFile()) {
      const content = await readFile(abs);
      files.push({
        rel,
        sha256: sha256Buffer(content),
        bytes: content.byteLength,
        buffer: content,
      });
    }
  }
  return files;
}

function packBinaryBundle(meta, chunks) {
  const headerBuf = Buffer.from(JSON.stringify(meta), "utf8");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(headerBuf.byteLength, 0);
  return Buffer.concat([BINARY_MAGIC, lenBuf, headerBuf, ...chunks]);
}

function unpackBundle(plaintext) {
  if (plaintext.byteLength >= 12 && plaintext.subarray(0, 8).equals(BINARY_MAGIC)) {
    const headerLen = plaintext.readUInt32BE(8);
    const headerEnd = 12 + headerLen;
    if (!Number.isSafeInteger(headerLen) || headerEnd > plaintext.byteLength) {
      throw new Error("Corrupt binary backup header length");
    }
    const meta = JSON.parse(plaintext.subarray(12, headerEnd).toString("utf8"));
    let offset = headerEnd;
    const readChunk = (bytes) => {
      if (!Number.isSafeInteger(bytes) || bytes < 0 || offset + bytes > plaintext.byteLength) {
        throw new Error("Truncated or corrupt binary backup payload");
      }
      const slice = plaintext.subarray(offset, offset + bytes);
      offset += bytes;
      return slice;
    };
    const pgBuf = meta.postgresBytes != null ? readChunk(meta.postgresBytes) : null;
    const mongoBuf = meta.mongoBytes != null ? readChunk(meta.mongoBytes) : null;
    const assets = (meta.assets ?? []).map((item) => ({
      rel: item.rel,
      sha256: item.sha256,
      buffer: readChunk(item.bytes),
    }));
    const paperclipData = (meta.paperclipData ?? []).map((item) => ({
      rel: item.rel,
      sha256: item.sha256,
      buffer: readChunk(item.bytes),
    }));
    return { pgBuf, mongoBuf, assets, paperclipData };
  }

  // Legacy v1 JSON payload compatibility.
  const payload = JSON.parse(plaintext.toString("utf8"));
  return {
    pgBuf: payload.postgres ? Buffer.from(payload.postgres.data, "base64") : null,
    mongoBuf: payload.mongo ? Buffer.from(payload.mongo.data, "base64") : null,
    assets: (payload.assets ?? []).map((file) => ({
      rel: file.rel,
      sha256: file.sha256,
      buffer: Buffer.from(file.base64, "base64"),
    })),
    paperclipData: [],
  };
}

async function restoreFileTree(files, destRoot, expectedTreeSha256, label) {
  await assertPathNotSymlink(destRoot, `${label} root directory`);
  await mkdir(destRoot, { recursive: true, mode: 0o700 });
  const restoredTree = [];
  for (const file of files) {
    const dest = resolveSafeAssetPath(destRoot, file.rel);
    await assertNoSymlinkInHierarchy(destRoot, dest);
    await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    const hash = sha256Buffer(file.buffer);
    if (hash !== file.sha256) throw new Error(`${label} digest mismatch: ${file.rel}`);
    await writeFileAtomic0600(dest, file.buffer);
    restoredTree.push([file.rel, hash]);
  }
  if (expectedTreeSha256 !== undefined) {
    const treeHash = sha256Buffer(Buffer.from(JSON.stringify(restoredTree)));
    if (treeHash !== expectedTreeSha256) {
      throw new Error(`Restored ${label} tree digest mismatch`);
    }
  }
  return restoredTree;
}

/**
 * Create a self-contained, encrypted, cross-DB + `/paperclip` + Skills/Catalog backup snapshot.
 */
export async function createEncryptedSnapshot({
  outDir,
  offsiteDir,
  masterKey,
  pgSnapshot,
  mongoSnapshot,
  pgUrl,
  pgDumpBin,
  mongoUri,
  assetsDir,
  paperclipDir,
}) {
  if (!masterKey || masterKey.length < 16) {
    throw new Error("masterKey (min 16 chars or 64-hex key) is required");
  }

  const snapshotId =
    new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z") +
    "-" +
    randomBytes(4).toString("hex");

  let pgBytes = null;
  if (pgSnapshot !== undefined) {
    pgBytes = Buffer.isBuffer(pgSnapshot) ? pgSnapshot : Buffer.from(JSON.stringify(pgSnapshot));
  } else if (pgUrl) {
    pgBytes = await runPgDumpSafe(pgUrl, pgDumpBin);
  }

  let mongoBytes = null;
  if (mongoSnapshot !== undefined) {
    mongoBytes = Buffer.isBuffer(mongoSnapshot)
      ? mongoSnapshot
      : Buffer.from(JSON.stringify(mongoSnapshot));
  } else if (mongoUri) {
    mongoBytes = await runMongoDumpSafe(mongoUri);
  }

  const warnings = [];
  const assets = assetsDir ? await collectFilesRecursive(assetsDir, "", warnings) : [];
  const paperclipData = paperclipDir ? await collectFilesRecursive(paperclipDir, "", warnings) : [];
  const hasSecretsMasterKey = paperclipData.some(
    (f) => /(?:^|\/)secrets\/master\.key$/.test(f.rel) && f.bytes >= 32,
  );
  for (const w of warnings) console.error(`Warning: ${w}`);
  const createdAt = new Date().toISOString();

  const headerMeta = {
    schema: "zhimai-org-backup/v2",
    snapshotId,
    createdAt,
    postgresBytes: pgBytes ? pgBytes.byteLength : null,
    mongoBytes: mongoBytes ? mongoBytes.byteLength : null,
    assets: assets.map((a) => ({ rel: a.rel, sha256: a.sha256, bytes: a.bytes })),
    paperclipData: paperclipData.map((a) => ({ rel: a.rel, sha256: a.sha256, bytes: a.bytes })),
  };
  const binaryChunks = [
    ...(pgBytes ? [pgBytes] : []),
    ...(mongoBytes ? [mongoBytes] : []),
    ...assets.map((a) => a.buffer),
    ...paperclipData.map((a) => a.buffer),
  ];

  const digests = {
    postgres: pgBytes ? sha256Buffer(pgBytes) : null,
    postgresBytes: pgBytes ? pgBytes.byteLength : null,
    mongo: mongoBytes ? sha256Buffer(mongoBytes) : null,
    mongoBytes: mongoBytes ? mongoBytes.byteLength : null,
    assetCount: assets.length,
    assetsTreeSha256: sha256Buffer(
      Buffer.from(JSON.stringify(assets.map((a) => [a.rel, a.sha256]))),
    ),
    paperclipDataCount: paperclipData.length,
    paperclipDataTreeSha256: sha256Buffer(
      Buffer.from(JSON.stringify(paperclipData.map((a) => [a.rel, a.sha256]))),
    ),
    hasSecretsMasterKey,
  };

  const plaintext = packBinaryBundle(headerMeta, binaryChunks);
  const { ciphertext, envelope } = encryptBundle(plaintext, masterKey);
  const archiveName = `${snapshotId}.enc`;
  const manifestName = `${snapshotId}.manifest.json`;

  const manifest = {
    schema: "zhimai-org-backup/v2",
    snapshotId,
    createdAt,
    archiveFile: archiveName,
    archiveBytes: ciphertext.byteLength,
    archiveSha256: sha256Buffer(ciphertext),
    digests,
    envelope,
  };

  await mkdir(outDir, { recursive: true, mode: 0o700 });
  const archivePath = path.join(outDir, archiveName);
  const manifestPath = path.join(outDir, manifestName);
  await writeFile(archivePath, ciphertext, { mode: 0o600 });
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });

  let offsiteManifestPath = null;
  if (offsiteDir) {
    await mkdir(offsiteDir, { recursive: true, mode: 0o700 });
    await copyFile(archivePath, path.join(offsiteDir, archiveName));
    offsiteManifestPath = path.join(offsiteDir, manifestName);
    await copyFile(manifestPath, offsiteManifestPath);
  }

  return { snapshotId, archivePath, manifestPath, offsiteManifestPath, manifest };
}

/**
 * Restore an encrypted backup onto a completely blank host/directory using ONLY
 * the manifest + ciphertext + masterKey (zero dependency on the old host machine).
 *
 * When `applyPgUrl` is provided, automatically runs `pg_restore` against the target
 * blank PostgreSQL database using safe environment variables (zero credentials on argv).
 */
export async function restoreToBlankHost({
  manifestPath,
  targetDir,
  masterKey,
  paperclipTargetDir,
  applyPgUrl,
  pgRestoreBin,
  applyMongoUri,
  mongoRestoreBin,
}) {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!["zhimai-org-backup/v1", "zhimai-org-backup/v2"].includes(manifest.schema)) {
    throw new Error(`Unsupported backup schema: ${manifest.schema}`);
  }
  assertSafeSingleFilename(manifest.archiveFile, "archiveFile");
  const archivePath = path.join(path.dirname(manifestPath), manifest.archiveFile);
  const ciphertext = await readFile(archivePath);
  if (
    ciphertext.byteLength !== manifest.archiveBytes ||
    sha256Buffer(ciphertext) !== manifest.archiveSha256
  ) {
    throw new Error("Backup ciphertext integrity check failed (SHA-256 mismatch)");
  }

  if (manifest.schema === "zhimai-org-backup/v2") {
    if (
      typeof manifest.digests?.assetsTreeSha256 !== "string" ||
      !/^[0-9a-f]{64}$/i.test(manifest.digests.assetsTreeSha256) ||
      typeof manifest.digests?.paperclipDataTreeSha256 !== "string" ||
      !/^[0-9a-f]{64}$/i.test(manifest.digests.paperclipDataTreeSha256)
    ) {
      throw new Error("Invalid or missing v2 backup tree digests in manifest");
    }
  }

  const plaintext = decryptBundle(ciphertext, manifest.envelope, masterKey);
  const { pgBuf, mongoBuf, assets, paperclipData } = unpackBundle(plaintext);

  await assertPathNotSymlink(targetDir, "target directory");
  await mkdir(targetDir, { recursive: true, mode: 0o700 });

  let restoredPgPath = null;
  let pgApplied = false;
  if (pgBuf) {
    if (sha256Buffer(pgBuf) !== manifest.digests.postgres) {
      throw new Error("Restored PostgreSQL snapshot digest mismatch");
    }
    restoredPgPath = path.join(targetDir, "postgres.dump");
    await writeFileAtomic0600(restoredPgPath, pgBuf);
  }

  let restoredMongoPath = null;
  if (mongoBuf) {
    if (sha256Buffer(mongoBuf) !== manifest.digests.mongo) {
      throw new Error("Restored MongoDB snapshot digest mismatch");
    }
    restoredMongoPath = path.join(targetDir, "mongo.archive.gz");
    await writeFileAtomic0600(restoredMongoPath, mongoBuf);
  }

  const restoredAssetsDir = path.join(targetDir, "assets");
  const restoredAssetsTree = await restoreFileTree(
    assets,
    restoredAssetsDir,
    manifest.digests.assetsTreeSha256,
    "asset",
  );

  let restoredPaperclipDir = null;
  let restoredPaperclipCount = 0;
  if (paperclipData.length > 0 || manifest.digests.paperclipDataTreeSha256) {
    restoredPaperclipDir = paperclipTargetDir ?? path.join(targetDir, "paperclip-data");
    const restoredPcTree = await restoreFileTree(
      paperclipData,
      restoredPaperclipDir,
      manifest.digests.paperclipDataTreeSha256,
      "paperclip-data",
    );
    restoredPaperclipCount = restoredPcTree.length;
  }

  if (applyPgUrl && restoredPgPath) {
    await runPgRestoreSafe(applyPgUrl, restoredPgPath, pgRestoreBin);
    pgApplied = true;
  }

  let mongoApplied = false;
  if (applyMongoUri && restoredMongoPath) {
    await runMongoRestoreSafe(applyMongoUri, restoredMongoPath, mongoRestoreBin);
    mongoApplied = true;
  }

  const summary = {
    snapshotId: manifest.snapshotId,
    restoredPgPath,
    pgApplied,
    restoredMongoPath,
    mongoApplied,
    restoredAssetsCount: restoredAssetsTree.length,
    restoredPaperclipDir,
    restoredPaperclipCount,
    hasSecretsMasterKey: Boolean(manifest.digests.hasSecretsMasterKey),
    verifiedDigests: manifest.digests,
  };
  await writeFileAtomic0600(
    path.join(targetDir, "restore-receipt.json"),
    JSON.stringify(summary, null, 2) + "\n",
  );
  return summary;
}

const isCliEntry =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  const [cmd, ...rest] = process.argv.slice(2);
  let parsedArgs;
  try {
    parsedArgs = parseArgs({
      args: rest,
      strict: true,
      allowPositionals: false,
      options: {
        out: { type: "string" },
        offsite: { type: "string" },
        "pg-url": { type: "string" },
        "mongo-uri": { type: "string" },
        assets: { type: "string" },
        "paperclip-dir": { type: "string" },
        "paperclip-target": { type: "string" },
        manifest: { type: "string" },
        target: { type: "string" },
        "key-file": { type: "string" },
        key: { type: "string" },
        "apply-pg": { type: "boolean", default: false },
        "apply-mongo": { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(`Invalid CLI arguments: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  const vals = parsedArgs.values;
  if (vals.key) {
    console.error("Warning: prefer ZHIMAI_BACKUP_KEY env var or --key-file instead of --key in argv.");
  }
  const masterKey = vals["key-file"]
    ? (await readFile(vals["key-file"], "utf8")).trim()
    : (process.env.ZHIMAI_BACKUP_KEY ?? vals.key ?? "");

  if (cmd === "backup") {
    const paperclipDir = vals["paperclip-dir"];
    const res = await createEncryptedSnapshot({
      outDir: vals.out ?? "./backups",
      offsiteDir: vals.offsite,
      masterKey,
      pgUrl: process.env.DATABASE_URL ?? vals["pg-url"],
      mongoUri: process.env.MONGODB_URI ?? vals["mongo-uri"],
      assetsDir: vals.assets,
      paperclipDir,
    });
    if (paperclipDir && !res.manifest.digests.hasSecretsMasterKey) {
      console.error(
        "Warning: --paperclip-dir did not contain a valid secrets/master.key (>=32 bytes). Ensure PAPERCLIP_SECRETS_MASTER_KEY is separately backed up so DB secrets remain decryptable.",
      );
    }
    console.log(
      JSON.stringify({
        ok: true,
        snapshotId: res.snapshotId,
        manifest: res.manifestPath,
        offsite: res.offsiteManifestPath,
        postgresBytes: res.manifest.digests.postgresBytes ?? null,
        mongoBytes: res.manifest.digests.mongoBytes ?? null,
        hasSecretsMasterKey: res.manifest.digests.hasSecretsMasterKey,
        paperclipDataCount: res.manifest.digests.paperclipDataCount,
      }),
    );
  } else if (cmd === "restore") {
    const manifestPath = vals.manifest;
    const targetDir = vals.target;
    if (!manifestPath || !targetDir) {
      console.error(
        "Usage: ZHIMAI_BACKUP_KEY=... backup-restore.mjs restore --manifest <path> --target <dir> [--paperclip-target <dir>] [--apply-pg] [--apply-mongo]",
      );
      process.exit(1);
    }
    const applyPgUrl = vals["apply-pg"]
      ? (process.env.DATABASE_URL ?? vals["pg-url"])
      : undefined;
    if (vals["apply-pg"] && !applyPgUrl) {
      console.error("--apply-pg requires DATABASE_URL env var (or --pg-url).");
      process.exit(1);
    }
    const applyMongoUri = vals["apply-mongo"]
      ? (process.env.MONGODB_URI ?? vals["mongo-uri"])
      : undefined;
    if (vals["apply-mongo"] && !applyMongoUri) {
      console.error("--apply-mongo requires MONGODB_URI env var (or --mongo-uri).");
      process.exit(1);
    }
    const res = await restoreToBlankHost({
      manifestPath,
      targetDir,
      masterKey,
      paperclipTargetDir: vals["paperclip-target"],
      applyPgUrl,
      applyMongoUri,
    });
    console.log(JSON.stringify({ ok: true, ...res }));
  } else {
    console.error("Usage: backup-restore.mjs <backup|restore> [options]");
    process.exit(1);
  }
}
