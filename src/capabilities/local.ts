import { execFile } from "node:child_process";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import type { BoatApi } from "../boat-api.ts";
import { operation } from "./api.ts";
import { errorResult, jsonResult } from "./result.ts";
import type { Capability, RunContext } from "./types.ts";

const MAX_FILES = 1000;
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const PARALLEL = 8;

const run = promisify(execFile);

interface LocalFile {
  /** Path relative to the pushed folder, with / separators. */
  relative: string;
  absolute: string;
  size: number;
}

/**
 * Capabilities that read this computer's files. Only the stdio server offers them, and only for
 * folders inside `root`, so a prompt cannot send files from elsewhere on the machine.
 */
export function localCapabilities(root: string): Capability[] {
  return [pushFolder(root)];
}

function pushFolder(root: string): Capability {
  return {
    name: "push_folder",
    title: "Copy a local folder into a sandbox",
    description: `Copy a folder from this computer into a sandbox, like \`boat push\`. In a git repository, only the files git tracks or does not ignore. Only folders inside ${root} can be copied, and symlinks are skipped. At most ${MAX_FILES} files and ${MAX_BYTES / 1024 / 1024} MB; files over ${MAX_FILE_BYTES / 1024 / 1024} MiB are skipped.`,
    toolset: "files",
    inputSchema: {
      type: "object",
      properties: {
        sandboxId: { type: "string", description: "Sandbox id." },
        localPath: {
          type: "string",
          description: `Folder on this computer, absolute or relative to ${root}.`,
        },
        remotePath: {
          type: "string",
          description:
            "Destination folder in the sandbox. Default: /home/user/<folder name>.",
        },
      },
      required: ["sandboxId", "localPath"],
    },
    returns:
      "{ remotePath: string; files: number; bytes: number; skipped: string[] }",
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    run: async (context, input) => {
      const folder = await folderInside(root, String(input.localPath));
      if (!folder) {
        return errorResult(
          `push_folder only copies folders inside ${root}. Ask the user to start the server there, or to set BOAT_MCP_LOCAL_ROOT.`
        );
      }
      const { files, skipped } = await collect(folder);
      const bytes = files.reduce((total, file) => total + file.size, 0);
      if (files.length > MAX_FILES || bytes > MAX_BYTES) {
        return errorResult(
          `The folder has ${files.length} files and ${Math.ceil(bytes / 1024 / 1024)} MB, over the limit of ${MAX_FILES} files and ${MAX_BYTES / 1024 / 1024} MB. Push a smaller folder.`
        );
      }
      const remotePath = String(
        input.remotePath ?? `/home/user/${path.basename(folder)}`
      ).replace(/\/+$/u, "");
      const failed = await upload(
        context,
        String(input.sandboxId),
        remotePath,
        files
      );
      if (failed.length > 0) {
        return errorResult(
          `Copied ${files.length - failed.length} of ${files.length} files. These failed: ${failed.slice(0, 10).join("; ")}`
        );
      }
      return jsonResult({ remotePath, files: files.length, bytes, skipped });
    },
  };
}

/** The real path of `requested`, or undefined when it is not a folder inside `root`. */
async function folderInside(
  root: string,
  requested: string
): Promise<string | undefined> {
  try {
    const base = await realpath(root);
    const folder = await realpath(path.resolve(base, requested));
    const inside = folder === base || folder.startsWith(`${base}${path.sep}`);
    if (!inside) {
      return undefined;
    }
    const info = await lstat(folder);
    return info.isDirectory() ? folder : undefined;
  } catch {
    return undefined;
  }
}

/** The files to push: what git would keep in a repository, everything else otherwise. */
async function collect(
  folder: string
): Promise<{ files: LocalFile[]; skipped: string[] }> {
  const relatives = (await gitFiles(folder)) ?? (await allFiles(folder));
  const entries = await Promise.all(
    relatives.map(async (relative) => {
      const absolute = path.join(folder, relative);
      try {
        const info = await lstat(absolute);
        return [{ relative, absolute, size: info.size, file: info.isFile() }];
      } catch {
        // Tracked by git but deleted from the working tree.
        return [];
      }
    })
  );
  const files: LocalFile[] = [];
  const skipped: string[] = [];
  for (const entry of entries.flat()) {
    if (!entry.file) {
      skipped.push(`${entry.relative} (symlink or special file)`);
    } else if (entry.size > MAX_FILE_BYTES) {
      skipped.push(
        `${entry.relative} (over ${MAX_FILE_BYTES / 1024 / 1024} MiB)`
      );
    } else {
      files.push({
        relative: entry.relative,
        absolute: entry.absolute,
        size: entry.size,
      });
    }
  }
  return { files, skipped };
}

async function gitFiles(folder: string): Promise<string[] | undefined> {
  try {
    const { stdout } = await run(
      "git",
      [
        "-C",
        folder,
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
      ],
      { maxBuffer: 64 * 1024 * 1024 }
    );
    return stdout.split("\0").filter(Boolean);
  } catch {
    return undefined;
  }
}

async function allFiles(folder: string): Promise<string[]> {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) =>
      path.relative(folder, path.join(entry.parentPath, entry.name))
    )
    .filter((relative) => !relative.split(path.sep).includes(".git"))
    .map((relative) => relative.split(path.sep).join("/"));
}

/** Writes the files a few at a time. Returns the ones that failed, with the reason. */
async function upload(
  context: RunContext,
  sandboxId: string,
  remotePath: string,
  files: LocalFile[],
  done = 0
): Promise<string[]> {
  const batch = files.slice(done, done + PARALLEL);
  if (batch.length === 0) {
    return [];
  }
  const failed = await Promise.all(
    batch.map((file) => writeOne(context.api, sandboxId, remotePath, file))
  );
  const finished = done + batch.length;
  await context.progress(
    `Copied ${finished} of ${files.length} files`,
    finished,
    files.length
  );
  const rest = await upload(context, sandboxId, remotePath, files, finished);
  return [
    ...failed.filter((reason): reason is string => reason !== undefined),
    ...rest,
  ];
}

async function writeOne(
  api: BoatApi,
  sandboxId: string,
  remotePath: string,
  file: LocalFile
): Promise<string | undefined> {
  const bytes = await readFile(file.absolute);
  const written = await api.call(operation("writeFile"), {
    sandboxId,
    path: `${remotePath}/${file.relative}`,
    content: bytes.toString("base64"),
    encoding: "base64",
  });
  return written.ok ? undefined : `${file.relative}: ${written.error.message}`;
}
