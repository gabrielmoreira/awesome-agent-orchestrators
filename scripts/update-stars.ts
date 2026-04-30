#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const README = join(dirname(fileURLToPath(import.meta.url)), "..", "README.md");

const ENTRY_RE = /^- \[([^\]]+)\]\(https:\/\/github\.com\/([^/\s]+)\/([^)\s]+)\)/;
const STAR_RE = /`⭐ [^`]+`/;
const EXISTING_STAR_RE = /`⭐ ([^`]+)`/;

const SORTED_SECTIONS = new Set([
  "Parallel Agent Runners",
  "Personal Assistants",
  "Multi-Agent Swarms",
  "Autonomous Loop Runners",
]);

type Repo = `${string}/${string}`;
type StarsByRepo = Map<Repo, number | undefined>;

const repoOf = (line: string): Repo | undefined => {
  const [, , owner, repo] = line.match(ENTRY_RE) ?? [];
  return owner && repo ? `${owner}/${repo}` : undefined;
};

const uniqueRepos = (lines: string[]) =>
  new Map(lines.map(repoOf).filter(Boolean).map((repo) => [repo, undefined])) as StarsByRepo;

const formatStars = (n: number) =>
  n >= 100_000 ? `${Math.round(n / 1000)}k`
  : n >= 1_000 ? `${+(n / 1000).toFixed(1)}k`
  : `${n}`;

const parseStars = (line: string) => {
  const raw = line.match(EXISTING_STAR_RE)?.[1]?.trim().toLowerCase();
  if (!raw) return undefined;

  const value = raw.endsWith("k") ? Number(raw.slice(0, -1)) * 1000 : Number(raw);
  return Number.isFinite(value) ? Math.trunc(value) : undefined;
};

const resolveToken = (): string => {
  const env = process.env.GITHUB_TOKEN?.trim();
  if (env) return env;

  try {
    return execSync("gh auth token", { encoding: "utf8", timeout: 5_000 }).trim();
  } catch {
    throw new Error(
      "No GitHub token found. Set GITHUB_TOKEN environment variable or authenticate with `gh auth login`.",
    );
  }
};

const fetchStars = async (repo: Repo, token: string) => {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}`, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "awesome-agent-orchestrators-stars-updater",
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json() as { stargazers_count?: number };
    return data.stargazers_count;
  } catch (e) {
    console.error(`  WARN ${repo}: ${e instanceof Error ? e.message : e}`);
    return undefined;
  }
};

const fetchAllStars = async (repos: StarsByRepo, token: string) => {
  console.error(`Fetching stars for ${repos.size} repos...`);

  for (const repo of repos.keys()) {
    const stars = await fetchStars(repo, token);
    repos.set(repo, stars);
    console.error(`  ${repo}: ${stars == null ? "N/A" : formatStars(stars)}`);
  }

  return repos;
};

const badgeLine = (line: string, stars: number) => {
  const badge = `\`⭐ ${formatStars(stars)}\``;
  if (STAR_RE.test(line)) {
    return line.replace(STAR_RE, badge);
  }
  // Insert after the markdown link, before the " - description"
  return line.replace(/^(- \[[^\]]+\]\([^)]+\))/, `$1 ${badge}`);
};

const starsOf = (line: string, starsByRepo: StarsByRepo) => {
  const repo = repoOf(line);
  return (repo && starsByRepo.get(repo)) ?? parseStars(line);
};

const refreshLine = (line: string, starsByRepo: StarsByRepo) => {
  const stars = starsOf(line, starsByRepo);
  return stars == null ? line : badgeLine(line, stars);
};

const compareLines = (starsByRepo: StarsByRepo) => (a: string, b: string) => {
  const sa = starsOf(a, starsByRepo);
  const sb = starsOf(b, starsByRepo);

  if (sa == null && sb == null) return 0;
  if (sa == null) return 1;
  if (sb == null) return -1;
  return sb - sa;
};

const transformReadme = (lines: string[], starsByRepo: StarsByRepo) => {
  const out: string[] = [];
  let section: string | undefined;

  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    const heading = line.match(/^## (.+)$/);

    if (heading) {
      section = heading[1].trim();
      out.push(line);
      i++;
      continue;
    }

    if (line === "---" || line.startsWith("# ")) {
      section = undefined;
      out.push(line);
      i++;
      continue;
    }

    if (section && SORTED_SECTIONS.has(section) && line.startsWith("- [")) {
      const block: string[] = [];

      while (i < lines.length && lines[i].startsWith("- [")) {
        block.push(lines[i++]);
      }

      const sorted = block
        .map((l) => refreshLine(l, starsByRepo))
        .sort(compareLines(starsByRepo));

      out.push(...sorted, "");
      continue;
    }

    out.push(line);
    i++;
  }

  return out.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\n?$/, "\n");
};

const main = async () => {
  const TOKEN = resolveToken();

  const lines = (await readFile(README, "utf8")).split(/\r?\n/);
  const starsByRepo = await fetchAllStars(uniqueRepos(lines), TOKEN);

  await writeFile(README, transformReadme(lines, starsByRepo));
  console.error("README.md updated.");
};

await main();
