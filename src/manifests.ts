export type ManifestKind =
  | "package.json"
  | "requirements.txt"
  | "pyproject.toml"
  | "go.mod"
  | "Cargo.toml";

export const SUPPORTED_MANIFEST_BASENAMES: ManifestKind[] = [
  "package.json",
  "requirements.txt",
  "pyproject.toml",
  "go.mod",
  "Cargo.toml",
];

export function detectManifestKind(filePath: string): ManifestKind | null {
  const normalized = filePath.replace(/\\/g, "/");
  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  if (SUPPORTED_MANIFEST_BASENAMES.includes(base as ManifestKind)) {
    return base as ManifestKind;
  }
  return null;
}

/**
 * Parses a dependency manifest file and returns a normalized Set of package names.
 * Versions are intentionally stripped so version-only bumps are never reported as churn.
 */
export function parseManifestDependencies(filePath: string, content: string): Set<string> {
  const kind = detectManifestKind(filePath);
  if (!kind || !content.trim()) return new Set();

  switch (kind) {
    case "package.json":
      return parsePackageJson(content);
    case "requirements.txt":
      return parseRequirementsTxt(content);
    case "pyproject.toml":
      return parsePyprojectToml(content);
    case "go.mod":
      return parseGoMod(content);
    case "Cargo.toml":
      return parseCargoToml(content);
  }
}

function parsePackageJson(content: string): Set<string> {
  const deps = new Set<string>();
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    const sections = [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ];
    for (const section of sections) {
      const obj = parsed[section];
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        for (const name of Object.keys(obj as Record<string, unknown>)) {
          const clean = name.trim();
          if (clean) deps.add(clean);
        }
      }
    }
  } catch {
    // Malformed historical JSON snapshot — skip gracefully.
  }
  return deps;
}

function normalizePythonPkg(raw: string): string {
  return raw.trim().toLowerCase().replace(/[-_.]+/g, "-");
}

function parseRequirementsTxt(content: string): Set<string> {
  const deps = new Set<string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line || line.startsWith("-") || line.startsWith("git+") || line.startsWith("http")) {
      continue;
    }
    // Match package name before extras, version specifiers, markers, or whitespace.
    const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line);
    if (match?.[1]) {
      deps.add(normalizePythonPkg(match[1]));
    }
  }
  return deps;
}

function extractInlineOrListPkg(raw: string): string | null {
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(trimmed);
  return match?.[1] ? normalizePythonPkg(match[1]) : null;
}

function parsePyprojectToml(content: string): Set<string> {
  const deps = new Set<string>();
  const lines = content.split(/\r?\n/);

  let section = "";
  let inDepArray = false;

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;

    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch?.[1]) {
      section = sectionMatch[1].trim();
      inDepArray = false;
      continue;
    }

    // PEP 621: [project] dependencies = [...] and [project.optional-dependencies]
    if (section === "project") {
      if (/^dependencies\s*=\s*\[/.test(line)) {
        const afterEq = line.slice(line.indexOf("[") + 1);
        const closeIdx = afterEq.indexOf("]");
        const chunk = closeIdx >= 0 ? afterEq.slice(0, closeIdx) : afterEq;
        for (const item of chunk.split(",")) {
          const pkg = extractInlineOrListPkg(item);
          if (pkg) deps.add(pkg);
        }
        inDepArray = closeIdx < 0;
        continue;
      }
      if (inDepArray) {
        const closeIdx = line.indexOf("]");
        const chunk = closeIdx >= 0 ? line.slice(0, closeIdx) : line;
        for (const item of chunk.split(",")) {
          const pkg = extractInlineOrListPkg(item);
          if (pkg) deps.add(pkg);
        }
        if (closeIdx >= 0) inDepArray = false;
        continue;
      }
    }

    if (section === "project.optional-dependencies" || section.startsWith("dependency-groups")) {
      const arrStart = line.indexOf("[");
      if (arrStart >= 0 && line.includes("=")) {
        const afterBracket = line.slice(arrStart + 1);
        const closeIdx = afterBracket.indexOf("]");
        const chunk = closeIdx >= 0 ? afterBracket.slice(0, closeIdx) : afterBracket;
        for (const item of chunk.split(",")) {
          const pkg = extractInlineOrListPkg(item);
          if (pkg) deps.add(pkg);
        }
        inDepArray = closeIdx < 0;
        continue;
      }
      if (inDepArray) {
        const closeIdx = line.indexOf("]");
        const chunk = closeIdx >= 0 ? line.slice(0, closeIdx) : line;
        for (const item of chunk.split(",")) {
          const pkg = extractInlineOrListPkg(item);
          if (pkg) deps.add(pkg);
        }
        if (closeIdx >= 0) inDepArray = false;
        continue;
      }
    }

    // Poetry: [tool.poetry.dependencies] / [tool.poetry.dev-dependencies] / [tool.poetry.group.*.dependencies]
    if (
      section === "tool.poetry.dependencies" ||
      section === "tool.poetry.dev-dependencies" ||
      /^tool\.poetry\.group\.[^.]+\.dependencies$/.test(section)
    ) {
      const kvMatch = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/.exec(line);
      if (kvMatch?.[1]) {
        const pkg = normalizePythonPkg(kvMatch[1]);
        if (pkg !== "python") deps.add(pkg);
      }
    }
  }

  return deps;
}

function parseGoMod(content: string): Set<string> {
  const deps = new Set<string>();
  let inRequireBlock = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, "").trim();
    if (!line) continue;

    if (/^require\s*\(\s*$/.test(line)) {
      inRequireBlock = true;
      continue;
    }
    if (inRequireBlock) {
      if (line === ")") {
        inRequireBlock = false;
        continue;
      }
      const modMatch = /^(\S+)\s+v?\S+/.exec(line);
      if (modMatch?.[1]) {
        deps.add(modMatch[1]);
      }
      continue;
    }

    const singleMatch = /^require\s+(\S+)\s+v?\S+/.exec(line);
    if (singleMatch?.[1]) {
      deps.add(singleMatch[1]);
    }
  }

  return deps;
}

function parseCargoToml(content: string): Set<string> {
  const deps = new Set<string>();
  let inDepsSection = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;

    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch?.[1]) {
      const section = sectionMatch[1].trim();
      inDepsSection =
        section === "dependencies" ||
        section === "dev-dependencies" ||
        section === "build-dependencies" ||
        section === "workspace.dependencies" ||
        /^target\.[^.]+\.(dependencies|dev-dependencies|build-dependencies)$/.test(section);
      continue;
    }

    if (inDepsSection) {
      const kvMatch = /^([A-Za-z0-9_-]+)\s*=/.exec(line);
      if (kvMatch?.[1]) {
        deps.add(kvMatch[1]);
      }
    }
  }

  return deps;
}
