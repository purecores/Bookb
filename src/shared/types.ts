export interface BookmarkFolder {
  id: string;
  name: string;
  rawName: string;
  parentId: string | null;
  path: string[];
  depth: number;
  directCount: number;
  totalCount: number;
  childrenIds: string[];
}

export interface BookmarkItem {
  id: string;
  title: string;
  description?: string;
  url: string;
  host: string;
  isLocal?: boolean;
  folderId: string;
  addDate?: number;
  iconId?: string;
}

export interface BookmarkStats {
  totalBookmarks: number;
  totalFolders: number;
  uniqueDomains: number;
  uniqueIcons: number;
  localBookmarks: number;
}

export interface BookmarkDataset {
  version: number;
  generatedAt: string;
  sourceFile: string;
  rootFolderId: string;
  stats: BookmarkStats;
  folders: BookmarkFolder[];
  items: BookmarkItem[];
}

export type IconMap = Record<string, string>;
