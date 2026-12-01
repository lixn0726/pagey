import { describe, expect, test } from "bun:test";
import type { FolderEntry } from "./api";
import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  clampSidebarWidth,
  collectInitialExpandedDirs,
  filterFolderTree,
  findAncestorDirs,
} from "./folderSidebar";

function makeFile(relPath: string, kind = "md"): FolderEntry {
  const parts = relPath.split("/");
  const name = parts[parts.length - 1] ?? relPath;
  return {
    name,
    path: `/root/${relPath}`,
    relPath,
    isDir: false,
    kind,
  };
}

function makeDir(relPath: string, children: FolderEntry[]): FolderEntry {
  const parts = relPath.split("/");
  const name = parts[parts.length - 1] ?? relPath;
  return {
    name,
    path: `/root/${relPath}`,
    relPath,
    isDir: true,
    children,
  };
}

describe("clampSidebarWidth", () => {
  test("falls back to default for non-finite or non-positive numbers", () => {
    expect(clampSidebarWidth(NaN)).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(Infinity)).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(-Infinity)).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(0)).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(-50)).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  test("clamps within [MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH] and rounds", () => {
    expect(clampSidebarWidth(100)).toBe(MIN_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(MIN_SIDEBAR_WIDTH)).toBe(MIN_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(250.6)).toBe(251);
    expect(clampSidebarWidth(MAX_SIDEBAR_WIDTH)).toBe(MAX_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(900)).toBe(MAX_SIDEBAR_WIDTH);
  });
});

describe("filterFolderTree", () => {
  const tree: FolderEntry[] = [
    makeDir("docs", [
      makeDir("docs/guides", [
        makeFile("docs/guides/intro.md"),
        makeFile("docs/guides/setup.docx", "docx"),
      ]),
      makeFile("docs/budget.xlsx", "xlsx"),
    ]),
    makeDir("reports", [
      makeFile("reports/q1.csv", "csv"),
      makeFile("reports/q2.csv", "csv"),
    ]),
    makeFile("README.md"),
  ];

  test("returns original entries for empty or whitespace query", () => {
    expect(filterFolderTree(tree, "")).toBe(tree);
    expect(filterFolderTree(tree, "   ")).toBe(tree);
  });

  test("filters files by name or relPath case-insensitively and prunes empty dirs", () => {
    const res = filterFolderTree(tree, "INTRO");
    expect(res).toEqual([
      makeDir("docs", [
        makeDir("docs/guides", [makeFile("docs/guides/intro.md")]),
      ]),
    ]);

    const byRel = filterFolderTree(tree, "guides/setup");
    expect(byRel).toEqual([
      makeDir("docs", [
        makeDir("docs/guides", [makeFile("docs/guides/setup.docx", "docx")]),
      ]),
    ]);
  });

  test("keeps directory contents when directory name matches and no child matches", () => {
    const res = filterFolderTree(tree, "reports");
    expect(res).toEqual([
      makeDir("reports", [
        makeFile("reports/q1.csv", "csv"),
        makeFile("reports/q2.csv", "csv"),
      ]),
    ]);
  });

  test("returns empty array when nothing matches", () => {
    expect(filterFolderTree(tree, "nonexistent")).toEqual([]);
  });
});

describe("findAncestorDirs", () => {
  const tree: FolderEntry[] = [
    makeDir("docs", [
      makeDir("docs/sub", [makeFile("docs/sub/spec.md")]),
    ]),
    makeFile("top.md"),
  ];

  test("returns outermost-to-innermost ancestor directory paths for nested files", () => {
    expect(findAncestorDirs(tree, "/root/docs/sub/spec.md")).toEqual([
      "/root/docs",
      "/root/docs/sub",
    ]);
  });

  test("returns empty array for top-level files or missing paths", () => {
    expect(findAncestorDirs(tree, "/root/top.md")).toEqual([]);
    expect(findAncestorDirs(tree, "/root/missing.md")).toEqual([]);
    expect(findAncestorDirs(tree, "")).toEqual([]);
  });
});

describe("collectInitialExpandedDirs", () => {
  test("expands all directories when total files <= maxAutoExpandFiles", () => {
    const entries: FolderEntry[] = [
      makeDir("a", [makeDir("a/b", [makeFile("a/b/one.md")])]),
      makeDir("c", [makeFile("c/two.md")]),
    ];
    const expanded = collectInitialExpandedDirs(entries, 40);
    expect(Array.from(expanded).sort()).toEqual(["/root/a", "/root/a/b", "/root/c"]);
  });

  test("expands only top-level directories when total files > max and top-level entries <= 8", () => {
    const manyFiles = Array.from({ length: 12 }, (_, i) => makeFile(`a/nested/f${i}.md`));
    const entries: FolderEntry[] = [
      makeDir("a", [makeDir("a/nested", manyFiles)]),
      makeDir("b", [makeFile("b/x.md")]),
    ];
    const expanded = collectInitialExpandedDirs(entries, 5);
    expect(Array.from(expanded).sort()).toEqual(["/root/a", "/root/b"]);
  });

  test("returns empty set for large projects with > 8 top-level entries", () => {
    const entries: FolderEntry[] = Array.from({ length: 9 }, (_, i) =>
      makeDir(`dir${i}`, [makeFile(`dir${i}/f.md`)])
    );
    const expanded = collectInitialExpandedDirs(entries, 5);
    expect(expanded.size).toBe(0);
  });
});
