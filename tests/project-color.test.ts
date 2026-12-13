import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { palette, projectColor, projectColorIndex, worktreeColor } from "../client/look.ts";
import { readableOn } from "../client/panes/layout.ts";
import { projectOrderKey } from "../shared/project-order.ts";
import { loadClient } from "./helpers/client-sandbox.ts";

const theme = (surface0: string) =>
  ({
    surface0, surface1: surface0, surface2: surface0,
    foreground: "#888888", foregroundMuted: "#888888", border: "#888888",
  }) as unknown as Parameters<typeof palette>[0];

const dark = palette(theme("#101010"));
const light = palette(theme("#ffffff"));

// Keep the original worktree hash here so a change to the shared hash cannot change both sides.
function originalHash(path: string): number {
  let h = 2166136261;
  for (let i = 0; i < path.length; i++) h = Math.imul(h ^ path.charCodeAt(i), 16777619);
  return h >>> 0;
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

describe("project colors", () => {
  test("each palette has eight distinct valid hexes separate from status and worktree colors", () => {
    const reserved = [dark, light].flatMap((p) => [p.running, p.warning, p.danger, p.success, ...p.worktrees]);
    for (const p of [dark, light]) {
      assert.equal(p.projects.length, 8);
      assert.equal(new Set(p.projects.map((c) => c.toLowerCase())).size, 8);
      for (const color of p.projects) {
        assert.match(color, /^#[0-9a-f]{6}$/i);
        assert.ok(!reserved.includes(color), color);
      }
    }
  });

  test("the letter meets AA contrast in both themes", () => {
    for (const p of [dark, light]) {
      for (const color of p.projects) {
        const a = luminance(color), b = luminance(readableOn(color));
        assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, color);
      }
    }
  });

  test("the host and root hash to a stable slot in both themes using projectOrderKey", () => {
    for (const [host, root] of [["h1", "/repos/app"], ["h2", "/repos/app"], ["h1", "/작업"], ["host", "C:\\repos\\app"]]) {
      const index = projectColorIndex(dark, host, root);
      assert.equal(index, projectColorIndex(dark, host, root));
      assert.equal(index, projectColorIndex(light, host, root));
      assert.equal(index, originalHash(projectOrderKey(host, root)) % dark.projects.length);
      assert.equal(projectColor(dark, host, root), dark.projects[index]);
      assert.equal(projectColor(light, host, root), light.projects[index]);
    }
  });

  test("valid overrides win and invalid overrides fall back to the automatic slot", () => {
    for (const p of [dark, light]) {
      const host = "h1", root = "/repos/app";
      const automatic = projectColorIndex(p, host, root);
      for (let i = 0; i < p.projects.length; i++) {
        assert.equal(projectColorIndex(p, host, root, i), i);
        assert.equal(projectColor(p, host, root, i), p.projects[i]);
      }
      for (const bad of [-1, 8, 1.5, NaN, null, undefined]) {
        assert.equal(projectColorIndex(p, host, root, bad), automatic);
        assert.equal(projectColor(p, host, root, bad), p.projects[automatic]);
      }
    }
  });

  test("worktree color output is unchanged after sharing the hash", () => {
    for (const p of [dark, light]) {
      for (const path of ["", "/repos/app", "/repos/app-feature", "/repos/작업 트리 ", "C:\\repos\\x", "/a".repeat(500), ...Array.from({ length: 64 }, (_, i) => "/repos/wt-" + i)]) {
        assert.equal(worktreeColor(p, path), p.worktrees[originalHash(path) % p.worktrees.length]);
      }
    }
  });
});

test("projectInitial skips punctuation and retains Unicode letters and digits", () => {
  // The client sandbox loads the real helper without importing React Native into Node.
  const { projectInitial } = loadClient<typeof import("../client/project-tile.tsx")>("client/project-tile.tsx");
  for (const [name, initial] of [["atrium", "A"], ["_project", "P"], ["아트리움", "아"], ["", "#"], [".dotfiles", "D"], ["漢字", "漢"], ["--42", "4"], ["---", "#"]]) {
    assert.equal(projectInitial(name), initial);
  }
});

describe("panel surface", () => {
  const colors = (surface0: string, surface1: string) =>
    ({ ...theme(surface0), surface1 }) as Parameters<typeof palette>[0];

  test("sits halfway between the base and the hover surface, so hover still shows on it", () => {
    assert.equal(palette(colors("#101010", "#202020")).panel, "#181818");
    assert.equal(palette(colors("rgb(240, 240, 240)", "#ffffff")).panel, "#f8f8f8");
  });

  test("falls back to the base surface when a color cannot be read", () => {
    assert.equal(palette(colors("#101010", "var(--surface1)")).panel, "#101010");
  });
});
