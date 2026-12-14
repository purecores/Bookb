import type { BookmarkDataset, BookmarkFolder, BookmarkItem, IconMap } from "../shared/types";

function cleanFolderName(rawName: string): string {
  const cleaned = rawName.replace(/\s*[（(]\d+[）)]\s*$/, "").trim();
  return cleaned || rawName;
}

function splitTitleAndDescription(rawTitle: string): { title: string; description: string } {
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

function extractHostInfo(url: string): { host: string; isLocal: boolean } {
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

export function parseNetscapeHtmlInBrowser(
  html: string,
  fileName: string
): { dataset: BookmarkDataset; iconMap: IconMap } {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const folders: BookmarkFolder[] = [];
  const items: BookmarkItem[] = [];
  const iconToId = new Map<string, string>();
  const iconMap: IconMap = {};
  const domains = new Set<string>();
  let folderSeq = 0;
  let itemSeq = 0;
  let localBookmarks = 0;

  function createFolder(rawName: string, parent: BookmarkFolder | null, depth: number): BookmarkFolder {
    const name = cleanFolderName(rawName);
    const folder: BookmarkFolder = {
      id: `f${folderSeq++}`,
      name,
      rawName,
      parentId: parent ? parent.id : null,
      path: parent ? [...parent.path, name] : [name],
      depth,
      directCount: 0,
      totalCount: 0,
      childrenIds: [],
    };
    folders.push(folder);
    if (parent) parent.childrenIds.push(folder.id);
    return folder;
  }

  function walkDl(dl: Element, currentFolder: BookmarkFolder | null, ancestors: BookmarkFolder[]): void {
    const children = Array.from(dl.children);
    for (let i = 0; i < children.length; i++) {
      const node = children[i];
      if (node.tagName !== "DT") continue;

      const h3 = node.querySelector(":scope > h3");
      if (h3) {
        const folder = createFolder(
          (h3.textContent || "未命名").trim(),
          currentFolder,
          ancestors.length
        );
        const nestedDl =
          node.querySelector(":scope > dl") ||
          (children[i + 1]?.tagName === "DL" ? children[i + 1] : null);
        if (nestedDl) {
          walkDl(nestedDl, folder, [...ancestors, folder]);
        }
        continue;
      }

      const a = node.querySelector(":scope > a");
      if (a) {
        const url = (a.getAttribute("href") || "").trim();
        if (!url) continue;
        const rawTitle = (a.textContent || url).trim();
        const { title, description } = splitTitleAndDescription(rawTitle);
        const { host, isLocal } = extractHostInfo(url);
        if (host) domains.add(host);
        if (isLocal) localBookmarks++;

        const iconAttr = a.getAttribute("icon") || "";
        let iconId: string | undefined;
        if (iconAttr.startsWith("data:image/")) {
          if (!iconToId.has(iconAttr)) {
            const id = `i${iconToId.size}`;
            iconToId.set(iconAttr, id);
            iconMap[id] = iconAttr;
          }
          iconId = iconToId.get(iconAttr);
        }

        const addDateRaw = Number.parseInt(a.getAttribute("add_date") || "", 10);
        const addDate = Number.isFinite(addDateRaw) && addDateRaw > 0 ? addDateRaw : undefined;

        const targetFolder = currentFolder || folders[0] || createFolder("书签栏", null, 0);
        targetFolder.directCount++;
        for (const anc of ancestors) anc.totalCount++;

        const item: BookmarkItem = {
          id: `b${itemSeq++}`,
          title,
          url,
          host,
          folderId: targetFolder.id,
        };
        if (description) item.description = description;
        if (isLocal) item.isLocal = true;
        if (addDate) item.addDate = addDate;
        if (iconId) item.iconId = iconId;
        items.push(item);
      }
    }
  }

  const rootDl = doc.querySelector("dl");
  if (rootDl) {
    walkDl(rootDl, null, []);
  }

  if (folders.length === 0) {
    createFolder("书签栏", null, 0);
  }

  return {
    dataset: {
      version: 1,
      generatedAt: new Date().toISOString(),
      sourceFile: fileName,
      rootFolderId: folders[0].id,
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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function exportDatasetToNetscapeHtml(dataset: BookmarkDataset, iconMap: IconMap): string {
  const folderById = new Map(dataset.folders.map((f) => [f.id, f]));
  const itemsByFolder = new Map<string, BookmarkItem[]>();
  for (const item of dataset.items) {
    const list = itemsByFolder.get(item.folderId) || [];
    list.push(item);
    itemsByFolder.set(item.folderId, list);
  }

  const lines: string[] = [
    "<!DOCTYPE NETSCAPE-Bookmark-file-1>",
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    "<TITLE>Bookmarks</TITLE>",
    "<H1>Bookmarks</H1>",
    "<DL><p>",
  ];

  function renderFolder(folder: BookmarkFolder, indent: number): void {
    const pad = "    ".repeat(indent);
    const toolbarAttr = folder.parentId === null ? ' PERSONAL_TOOLBAR_FOLDER="true"' : "";
    lines.push(`${pad}<DT><H3${toolbarAttr}>${escapeHtml(folder.name)}</H3>`);
    lines.push(`${pad}<DL><p>`);

    for (const childId of folder.childrenIds) {
      const child = folderById.get(childId);
      if (child) renderFolder(child, indent + 1);
    }

    const folderItems = itemsByFolder.get(folder.id) || [];
    const itemPad = "    ".repeat(indent + 1);
    for (const item of folderItems) {
      const fullTitle = item.description ? `${item.title} - ${item.description}` : item.title;
      const dateAttr = item.addDate ? ` ADD_DATE="${item.addDate}"` : "";
      const iconData = item.iconId ? iconMap[item.iconId] : undefined;
      const iconAttr = iconData ? ` ICON="${escapeHtml(iconData)}"` : "";
      lines.push(
        `${itemPad}<DT><A HREF="${escapeHtml(item.url)}"${dateAttr}${iconAttr}>${escapeHtml(fullTitle)}</A>`
      );
    }

    lines.push(`${pad}</DL><p>`);
  }

  const roots = dataset.folders.filter((f) => f.parentId === null);
  for (const root of roots) {
    renderFolder(root, 1);
  }

  lines.push("</DL><p>");
  return lines.join("\n");
}
