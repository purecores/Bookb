import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DEFAULT_SOURCE = "D:/Download/bookmarks_2026_12_14.html";
const sourceArg = process.argv[2] || DEFAULT_SOURCE;
const sourcePath = path.resolve(sourceArg);

if (!fs.existsSync(sourcePath)) {
  console.error(`Source bookmark file not found: ${sourcePath}`);
  process.exit(1);
}

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeHtmlEntities(input) {
  if (!input) return "";
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[entity] ?? match;
  });
}

function cleanFolderName(rawName) {
  const cleaned = rawName.replace(/\s*[（(]\d+[）)]\s*$/, "").trim();
  return cleaned || rawName;
}

function splitTitleAndDescription(rawTitle) {
  const normalized = rawTitle.trim().replace(/\s+/g, " ");
  const sepIndex = normalized.indexOf(" - ");
  if (sepIndex >= 2 && sepIndex <= 64) {
    const left = normalized.slice(0, sepIndex).trim();
    const right = normalized.slice(sepIndex + 3).trim();
    if (left.length >= 2 && right.length >= 2 && !/^[a-z]/.test(right)) {
      return { title: left, description: right };
    }
    if (
      left.length >= 2 &&
      (right.length >= 8 || /[\u4e00-\u9fff]/.test(right)) &&
      !right.startsWith("box")
    ) {
      return { title: left, description: right };
    }
  }
  return { title: normalized, description: "" };
}

function extractHostInfo(url) {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();
    const isLocal =
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname.endsWith(".local") ||
      hostname.endsWith(".lan") ||
      /^10\./.test(hostname) ||
      /^192\.168\./.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname);
    return { host: hostname, isLocal };
  } catch {
    return { host: "", isLocal: true };
  }
}

function parseAttributes(attrText) {
  const attrs = {};
  const regex = /([A-Z0-9_-]+)="([^"]*)"/gi;
  let match;
  while ((match = regex.exec(attrText)) !== null) {
    attrs[match[1].toUpperCase()] = match[2];
  }
  return attrs;
}

function parseBookmarksHtml(html) {
  const lines = html.split(/\r?\n/);

  const folders = [];
  const stack = [];
  let pendingFolder = null;

  const items = [];
  const iconHashToId = new Map();
  const iconMap = {};
  const domains = new Set();
  let folderSeq = 0;
  let itemSeq = 0;
  let localBookmarks = 0;

  for (const line of lines) {
    const h3Match = line.match(/<DT><H3([^>]*)>(.*?)<\/H3>/i);
    if (h3Match) {
      const rawName = decodeHtmlEntities(h3Match[2].trim());
      const name = cleanFolderName(rawName);
      const parent = stack.length > 0 ? stack[stack.length - 1] : null;
      const id = `f${folderSeq++}`;
      const folder = {
        id,
        name,
        rawName,
        parentId: parent ? parent.id : null,
        path: parent ? [...parent.path, name] : [name],
        depth: stack.length,
        directCount: 0,
        totalCount: 0,
        childrenIds: [],
      };
      folders.push(folder);
      if (parent) {
        parent.childrenIds.push(id);
      }
      pendingFolder = folder;
      continue;
    }

    if (/<DL>/i.test(line)) {
      if (pendingFolder) {
        stack.push(pendingFolder);
        pendingFolder = null;
      }
      continue;
    }

    const aMatch = line.match(/<DT><A\s+([^>]*)>(.*?)<\/A>/i);
    if (aMatch) {
      const attrs = parseAttributes(aMatch[1]);
      const url = decodeHtmlEntities((attrs.HREF || "").trim());
      if (!url) continue;

      const rawTitle = decodeHtmlEntities(aMatch[2].trim()) || url;
      const { title, description } = splitTitleAndDescription(rawTitle);
      const { host, isLocal } = extractHostInfo(url);
      if (host) domains.add(host);
      if (isLocal) localBookmarks++;

      let iconId;
      if (attrs.ICON && attrs.ICON.startsWith("data:image/")) {
        const hash = crypto.createHash("sha1").update(attrs.ICON).digest("hex");
        if (!iconHashToId.has(hash)) {
          const newId = `i${iconHashToId.size}`;
          iconHashToId.set(hash, newId);
          iconMap[newId] = attrs.ICON;
        }
        iconId = iconHashToId.get(hash);
      }

      const addDateRaw = attrs.ADD_DATE ? Number.parseInt(attrs.ADD_DATE, 10) : Number.NaN;
      const addDate = Number.isFinite(addDateRaw) && addDateRaw > 0 ? addDateRaw : undefined;

      const currentFolder = stack.length > 0 ? stack[stack.length - 1] : folders[0];
      const folderId = currentFolder ? currentFolder.id : "f0";

      if (currentFolder) {
        currentFolder.directCount++;
      }
      for (const ancestor of stack) {
        ancestor.totalCount++;
      }

      const item = {
        id: `b${itemSeq++}`,
        title,
        url,
        host,
        folderId,
      };
      if (description) item.description = description;
      if (isLocal) item.isLocal = true;
      if (addDate) item.addDate = addDate;
      if (iconId) item.iconId = iconId;

      items.push(item);
      continue;
    }

    if (/<\/DL>/i.test(line)) {
      if (stack.length > 0) {
        stack.pop();
      }
    }
  }

  return {
    dataset: {
      version: 1,
      generatedAt: new Date().toISOString(),
      sourceFile: path.basename(sourcePath),
      rootFolderId: folders[0]?.id ?? "f0",
      stats: {
        totalBookmarks: items.length,
        totalFolders: folders.length,
        uniqueDomains: domains.size,
        uniqueIcons: Object.keys(iconMap).length,
        localBookmarks,
      },
      folders,
      items,
    },
    iconMap,
  };
}

const rawHtml = fs.readFileSync(sourcePath, "utf8");
const { dataset, iconMap } = parseBookmarksHtml(rawHtml);

const outDir = path.resolve("public/data");
fs.mkdirSync(outDir, { recursive: true });

const bookmarksJson = JSON.stringify(dataset);
const iconsJson = JSON.stringify(iconMap);

fs.writeFileSync(path.join(outDir, "bookmarks.json"), bookmarksJson, "utf8");
fs.writeFileSync(path.join(outDir, "icons.json"), iconsJson, "utf8");

console.log(`Imported ${dataset.stats.totalBookmarks} bookmarks across ${dataset.stats.totalFolders} folders.`);
console.log(`Bookmarks JSON: ${(bookmarksJson.length / 1024).toFixed(1)} KB (raw HTML was ${(rawHtml.length / 1024).toFixed(1)} KB)`);
console.log(`Icons JSON: ${dataset.stats.uniqueIcons} unique (${(iconsJson.length / 1024).toFixed(1)} KB)`);
