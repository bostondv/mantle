/**
 * Which features a change affects, for the e2e and quality runs of `--changed` (which `npm run verify` uses). The feature
 * map's `owns` says whose a file is; the import graph adds the features that use it. Whatever this cannot place runs everything.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { selectChanged, type Feature } from 'featuremap';
import { adapter } from '../../e2e/featuremap.adapter.ts';
import { features } from '../../e2e/features/index.ts';
import { corePath, ROOT } from './layout.ts';
import { appFiles } from './speed.ts';

export type Selection = { all: true; why: string } | { all: false; ids: string[] };

export interface Project {
  features: Feature[];
  sharedGlobs: string[];
  /** file -> the files that import it */
  importers: Map<string, string[]>;
  /** feature file (e2e/features/<area>.ts) -> the ids it defines */
  defined: Map<string, string[]>;
  read: (file: string) => string | null;
}

/** These import every screen or route only to mount it, so they do not make a file shared. */
const REGISTRY = /^packages\/core\/(web\/src\/(App|router|sheets)\.tsx?|worker\/src\/household\/app\.ts)$/;
/** Hand-written browser tests. features.spec.ts is the generated suite's and is shared. */
const SPEC = /^(apps\/cloud\/)?e2e\/(?!features\.spec)[^/]+\.spec\.ts$/;
const FEATURE_INDEX = /(^|\/)e2e\/features\/index\.ts$/;

export function affected(files: string[], p: Project): Selection {
  const ids = new Set<string>();
  const all = (why: string): Selection => ({ all: true, why });
  const isShared = (f: string) => selectChanged(p.features, [f], p.sharedGlobs).all;
  const owners = (f: string) => selectChanged(p.features, [f]).features.map((x) => x.id);

  for (const file of files) {
    if (isShared(file)) return all(`${file} is shared`);
    if (SPEC.test(file)) {
      // its tagged features; tests with no tag always run
      for (const [, id] of (p.read(file) ?? '').matchAll(/@feat:([\w.-]+)/g)) ids.add(id!);
      continue;
    }
    const defined = p.defined.get(file);
    if (defined) {
      if (p.importers.get(file)?.some((f) => !FEATURE_INDEX.test(f))) return all(`${file} is used by other feature files`);
      defined.forEach((id) => ids.add(id));
      continue;
    }
    if (!owners(file).length) return all(`no feature owns ${file}`);
    const seen = new Set([file]);
    for (const f of seen) {
      for (const id of owners(f)) ids.add(id);
      for (const importer of p.importers.get(f) ?? []) {
        if (REGISTRY.test(importer)) continue;
        if (isShared(importer)) return all(`${file} is used by shared ${importer}`);
        seen.add(importer);
      }
    }
  }
  return { all: false, ids: p.features.map((f) => f.id).filter((id) => ids.has(id)) };
}

/** Relative imports of each source file, turned round. Type-only imports change nothing at run time. */
export function importGraph(sources: Map<string, string>): Map<string, string[]> {
  const importers = new Map<string, string[]>();
  for (const [file, text] of sources) {
    for (const m of text.matchAll(/(?<!\bimport type\b[^;'"]*?)(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)'(\.{1,2}\/[^']+)'/g)) {
      const target = path.posix.join(path.posix.dirname(file), m[1]!);
      importers.set(target, [...(importers.get(target) ?? []), file]);
    }
  }
  return importers;
}

async function project(): Promise<Project> {
  const roots = [...new Set([corePath(), ROOT])];
  const sources = new Map<string, string>();
  const defined = new Map<string, string[]>();
  for (const root of roots) {
    const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', '*.ts', '*.tsx'], { cwd: root, encoding: 'utf8' });
    for (const file of appFiles(listed.split('\n').filter(Boolean))) {
      const full = path.join(root, file);
      if (!fs.existsSync(full)) continue;
      sources.set(file, fs.readFileSync(full, 'utf8'));
      if (!/(^|\/)e2e\/features\/(?!index\.ts|perf\.ts|journeys\.ts)[^/]+$/.test(file)) continue;
      const exported = Object.values((await import(full)) as Record<string, unknown>).flat() as Array<Partial<Feature> | null>;
      const ids = exported.flatMap((x) => (x?.id && x.owns ? [x.id] : []));
      if (ids.length) defined.set(file, ids);
    }
  }
  const read = (file: string) => {
    const root = roots.find((r) => fs.existsSync(path.join(r, file)));
    return root ? fs.readFileSync(path.join(root, file), 'utf8') : null;
  };
  return { features, sharedGlobs: adapter.sharedGlobs!, importers: importGraph(sources), defined, read };
}

/**
 * The features to run for these changed files (lib/speed.ts: filesSinceLive, then appFiles or speedFiles). Null files, when git
 * cannot say or nothing changed, run everything. Prints what it decided.
 */
export async function featuresFor(label: string, files: string[] | null): Promise<Feature[]> {
  const sel: Selection = files ? affected(files, await project()) : { all: true, why: 'no changed files to go by' };
  if (sel.all) {
    console.log(`${label} --changed: selecting every feature, ${sel.why}`);
    return features;
  }
  console.log(`${label} --changed: ${files!.length} changed file(s) affect ${sel.ids.length} of ${features.length} features`);
  return features.filter((f) => sel.ids.includes(f.id));
}
