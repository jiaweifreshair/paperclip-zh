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
 * - Zero secrets on subprocess argv: PG credentials pass via env vars, Mongo URI passes via a
 *   mode-0600 temporary config file, and backup keys should come from env or `--key-file`.
 * - Strict path traversal & symlink checks on `manifest.archiveFile` and every restored asset.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const execFileAsync = promisify(execFile);
const BINARY_MAGIC = Buffer.from("ZMBK02\0\0", "ascii");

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

async function assertNoSymlinkInHierarchy(rootDir, destPath) {
  const resolvedRoot = path.resolve(rootDir);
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

function buildPgEnvFromUrl(pgUrl) {
  const parsed = new URL(pgUrl);
  const env = { ...process.env };
  if (parsed.hostname) env.PGHOST = parsed.hostname;
  if (parsed.port) env.PGPORT = parsed.port;
  if (parsed.username) env.PGUSER = decodeURIComponent(parsed.username);
  if (parsed.password) env.PGPASSWORD = decodeURIComponent(parsed.password);
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  if (dbName) env.PGDATABASE = dbName;
  const sslMode = parsed.searchParams.get("sslmode");
  if (sslMode) env.PGSSLMODE = sslMode;
  return env;
}

async function runPgDumpSafe(pgUrl) {
  try {
    const { stdout } = await execFileAsync("pg_dump", ["-Fc", "--no-acl", "--no-owner"], {
      env: buildPgEnvFromUrl(pgUrl),
      encoding: "buffer",
      maxBuffer: 512 * 1024 * 1024,
    });
    return stdout;
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? err.code : "unknown";
    throw new Error(`pg_dump failed (code=${String(code)}; credentials redacted)`);
  }
}

async function runMongoDumpSafe(mongoUri) {
  const cfgPath = path.join(os.tmpdir(), `zm-mongodump-${randomBytes(8).toString("hex")}.yaml`);
  const safeYaml = `uri: ${JSON.stringify(mongoUri)}\n`;
  await writeFile(cfgPath, safeYaml, { mode: 0o600, flag: "wx" });
  try {
    const { stdout } = await execFileAsync(
      "mongodump",
      ["--quiet", `--config=${cfgPath}`, "--archive", "--gzip"],
      { encoding: "buffer", maxBuffer: 512 * 1024 * 1024 },
    );
    return stdout;
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? err.code : "unknown";
    throw new Error(`mongodump failed (code=${String(code)}; credentials redacted)`);
  } finally {
    await unlink(cfgPath).catch(() => {});
  }
}

async function collectFilesRecursive(rootDir, baseRel = "") {
  const entries = await readdir(rootDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const abs = path.join(rootDir, entry.name);
    const rel = baseRel ? `${baseRel}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      files.push(...(await collectFilesRecursive(abs, rel)));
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
    const meta = JSON.parse(plaintext.subarray(12, headerEnd).toString("utf8"));
    let offset = headerEnd;
    const readChunk = (bytes) => {
      if (offset + bytes > plaintext.byteLength) {
        throw new Error("Truncated binary backup payload");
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
    return { pgBuf, mongoBuf, assets };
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
  };
}

/**
 * Create a self-contained, encrypted, cross-DB + asset backup snapshot.
 */
export async function createEncryptedSnapshot({
  outDir,
  offsiteDir,
  masterKey,
  pgSnapshot,
  mongoSnapshot,
  pgUrl,
  mongoUri,
  assetsDir,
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
    pgBytes = await runPgDumpSafe(pgUrl);
  }

  let mongoBytes = null;
  if (mongoSnapshot !== undefined) {
    mongoBytes = Buffer.isBuffer(mongoSnapshot)
      ? mongoSnapshot
      : Buffer.from(JSON.stringify(mongoSnapshot));
  } else if (mongoUri) {
    mongoBytes = await runMongoDumpSafe(mongoUri);
  }

  const assets = assetsDir ? await collectFilesRecursive(assetsDir) : [];
  const createdAt = new Date().toISOString();

  const headerMeta = {
    schema: "zhimai-org-backup/v2",
    snapshotId,
    createdAt,
    postgresBytes: pgBytes ? pgBytes.byteLength : null,
    mongoBytes: mongoBytes ? mongoBytes.byteLength : null,
    assets: assets.map((a) => ({ rel: a.rel, sha256: a.sha256, bytes: a.bytes })),
  };
  const binaryChunks = [
    ...(pgBytes ? [pgBytes] : []),
    ...(mongoBytes ? [mongoBytes] : []),
    ...assets.map((a) => a.buffer),
  ];

  const digests = {
    postgres: pgBytes ? sha256Buffer(pgBytes) : null,
    mongo: mongoBytes ? sha256Buffer(mongoBytes) : null,
    assetCount: assets.length,
    assetsTreeSha256: sha256Buffer(
      Buffer.from(JSON.stringify(assets.map((a) => [a.rel, a.sha256]))),
    ),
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
 */
export async function restoreToBlankHost({ manifestPath, targetDir, masterKey }) {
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

  const plaintext = decryptBundle(ciphertext, manifest.envelope, masterKey);
  const { pgBuf, mongoBuf, assets } = unpackBundle(plaintext);

  await mkdir(targetDir, { recursive: true, mode: 0o700 });

  let restoredPgPath = null;
  if (pgBuf) {
    if (sha256Buffer(pgBuf) !== manifest.digests.postgres) {
      throw new Error("Restored PostgreSQL snapshot digest mismatch");
    }
    restoredPgPath = path.join(targetDir, "postgres.dump");
    await writeFile(restoredPgPath, pgBuf, { mode: 0o600 });
  }

  let restoredMongoPath = null;
  if (mongoBuf) {
    if (sha256Buffer(mongoBuf) !== manifest.digests.mongo) {
      throw new Error("Restored MongoDB snapshot digest mismatch");
    }
    restoredMongoPath = path.join(targetDir, "mongo.archive.gz");
    await writeFile(restoredMongoPath, mongoBuf, { mode: 0o600 });
  }

  const restoredAssetsDir = path.join(targetDir, "assets");
  await mkdir(restoredAssetsDir, { recursive: true, mode: 0o700 });
  const restoredTree = [];
  for (const file of assets) {
    const dest = resolveSafeAssetPath(restoredAssetsDir, file.rel);
    await assertNoSymlinkInHierarchy(restoredAssetsDir, dest);
    await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    const hash = sha256Buffer(file.buffer);
    if (hash !== file.sha256) throw new Error(`Asset digest mismatch: ${file.rel}`);
    await writeFile(dest, file.buffer, { mode: 0o600 });
    restoredTree.push([file.rel, hash]);
  }
  const treeHash = sha256Buffer(Buffer.from(JSON.stringify(restoredTree)));
  if (treeHash !== manifest.digests.assetsTreeSha256) {
    throw new Error("Restored assets tree digest mismatch");
  }

  const summary = {
    snapshotId: manifest.snapshotId,
    restoredPgPath,
    restoredMongoPath,
    restoredAssetsCount: restoredTree.length,
    verifiedDigests: manifest.digests,
  };
  await writeFile(
    path.join(targetDir, "restore-receipt.json"),
    JSON.stringify(summary, null, 2) + "\n",
    { mode: 0o600 },
  );
  return summary;
}

const isCliEntry =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isCliEntry) {
  const [cmd, ...rest] = process.argv.slice(2);
  const arg = (flag) => {
    const i = rest.indexOf(flag);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const keyFile = arg("--key-file");
  const cliKey = arg("--key");
  if (cliKey) {
    console.error("Warning: prefer ZHIMAI_BACKUP_KEY env var or --key-file instead of --key in argv.");
  }
  const masterKey = keyFile
    ? (await readFile(keyFile, "utf8")).trim()
    : (process.env.ZHIMAI_BACKUP_KEY ?? cliKey ?? "");

  if (cmd === "backup") {
    const res = await createEncryptedSnapshot({
      outDir: arg("--out") ?? "./backups",
      offsiteDir: arg("--offsite"),
      masterKey,
      pgUrl: process.env.DATABASE_URL ?? arg("--pg-url"),
      mongoUri: process.env.MONGODB_URI ?? arg("--mongo-uri"),
      assetsDir: arg("--assets"),
    });
    console.log(
      JSON.stringify({
        ok: true,
        snapshotId: res.snapshotId,
        manifest: res.manifestPath,
        offsite: res.offsiteManifestPath,
      }),
    );
  } else if (cmd === "restore") {
    const manifestPath = arg("--manifest");
    const targetDir = arg("--target");
    if (!manifestPath || !targetDir) {
      console.error(
        "Usage: ZHIMAI_BACKUP_KEY=... backup-restore.mjs restore --manifest <path> --target <dir>",
      );
      process.exit(1);
    }
    const res = await restoreToBlankHost({ manifestPath, targetDir, masterKey });
    console.log(JSON.stringify({ ok: true, ...res }));
  } else {
    console.error("Usage: backup-restore.mjs <backup|restore> [options]");
    process.exit(1);
  }
}
