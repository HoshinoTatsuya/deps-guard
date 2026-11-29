#!/usr/bin/env bash
# Consumer matrix: the built package (npm pack) is installed into throwaway
# projects with different module settings (CommonJS node10 without an exports map,
# node16, nodenext, ESM with nodenext and with bundler), everywhere strict +
# exactOptionalPropertyTypes and WITHOUT skipLibCheck: the package declarations are checked
# by the consumer's compiler. Subpaths are taken from the `exports` map of package.json, not
# from a list here: a new entry will not stay unchecked. In each project:
# tsc, loading each entry at runtime (require for CJS, import for ESM),
# ts-jest for CJS projects, and running the installed CLI (`bin`) on a small
# project with the expected exit code.
#
# Installation only from the local pnpm store (--offline), without the network.
# Run: scripts/consumer-matrix.sh (or pnpm run test:consumers) under the shared
# run lock. Directories come from mkdtemp and are removed at the end.
set -euo pipefail
export COREPACK_ENABLE_NETWORK=0
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/deps-guard-consumers-XXXXXX")"
cleanup() {
  case "${WORK}" in
    "${TMPDIR:-/tmp}"/deps-guard-consumers-*) rm -rf "${WORK}" ;;
  esac
}
trap cleanup EXIT

(cd "${ROOT}" && pnpm build >/dev/null && npm pack --silent --pack-destination "${WORK}" >/dev/null)
TARBALL="$(ls "${WORK}"/hoshinotatsuya-deps-guard-*.tgz)"
VERSION="$(node -p 'require(process.argv[1]).version' "${ROOT}/package.json")"

# Package entries from the exports map: '.' → '@hoshinotatsuya/deps-guard', './jest' → '@hoshinotatsuya/deps-guard/jest'.
# bash 3.2 (macOS) has no mapfile: read line by line.
ENTRIES=()
while IFS= read -r entry; do
  ENTRIES+=("${entry}")
done < <(node -e '
  const p = require(process.argv[1]);
  for (const key of Object.keys(p.exports)) {
    if (key.endsWith(".json")) continue;
    console.log(key === "." ? p.name : p.name + key.slice(1));
  }' "${ROOT}/package.json")
if [[ "${#ENTRIES[@]}" -lt 2 ]]; then
  echo "the exports map gave ${#ENTRIES[@]} entries, expected at least 2"; exit 1
fi

# Import of each entry + use of types with optional fields (exactOptionalPropertyTypes)
# + an assertion that no export became any (an unresolved type silently turns into any).
CONSUMER_TS="$(
  for index in "${!ENTRIES[@]}"; do echo "import * as entry${index} from '${ENTRIES[index]}';"; done
  cat <<'TS'
import {
  DepsGuard,
  EXIT_CODE,
  type CheckOptions,
  type CheckReport,
  type DanglingReference,
  type FetchMetadataOptions,
  type LockedConfigDependency,
  type Verdict,
} from '@hoshinotatsuya/deps-guard';
import { depsGuardGate } from '@hoshinotatsuya/deps-guard/jest';

type IsAny<T> = 0 extends 1 & T ? true : false;
type NotAny<T> = IsAny<T> extends true ? never : true;
export const typed: [
  NotAny<typeof DepsGuard>, NotAny<typeof depsGuardGate>, NotAny<CheckReport>, NotAny<DanglingReference>,
  NotAny<LockedConfigDependency>,
] = [true, true, true, true, true];

const options: CheckOptions = { root: '.', baseRef: 'origin/main', now: new Date(0) };
const fetchOptions: FetchMetadataOptions = {
  registry: 'http://127.0.0.1:9/',
  packages: [],
  scopeRegistries: { '@corp': 'http://127.0.0.1:9/' },
  timeoutMs: 1000,
};
const verdict: Verdict = 'matured';
export const usage = {
  check: () => DepsGuard.check(options),
  code: (report: CheckReport) => DepsGuard.exitCode(report) === EXIT_CODE.clean,
  fetch: () => DepsGuard.fetchMetadata(fetchOptions),
  verdict,
};
TS
  printf 'export const entries = [%s];\n' "$(for index in "${!ENTRIES[@]}"; do printf 'entry%s, ' "${index}"; done)"
)"

SPEC_TS="import { entries } from './consumer';

it('every package entry loads and exports something', () => {
  expect(entries.map((entry) => Object.keys(entry).length > 0)).toEqual(entries.map(() => true));
});
"

# The `/jest` entry declares tests through @jest/globals, which loads only inside jest: outside it
# this entry gets a path resolution and file existence check; loading happens in ts-jest (CJS projects).
RUNTIME_CJS="const fs = require('fs'); const names = JSON.parse(process.argv[1]);
for (const name of names) {
  if (name.endsWith('/jest')) { const file = require.resolve(name); if (!fs.existsSync(file)) { console.error('no file: ' + file); process.exit(1); } continue; }
  const m = require(name); if (Object.keys(m).length === 0) { console.error('empty: ' + name); process.exit(1); }
}"
RUNTIME_ESM="import { existsSync } from 'node:fs'; import { fileURLToPath } from 'node:url'; const names = JSON.parse(process.argv[1]);
for (const name of names) {
  if (name.endsWith('/jest')) { const file = fileURLToPath(import.meta.resolve(name)); if (!existsSync(file)) { console.error('no file: ' + file); process.exit(1); } continue; }
  const m = await import(name); if (Object.keys(m).filter((k) => k !== 'default').length === 0) { console.error('empty: ' + name); process.exit(1); }
}"
NAMES_JSON="$(printf '%s\n' "${ENTRIES[@]}" | node -e 'console.log(JSON.stringify(require("fs").readFileSync(0, "utf8").trim().split("\n")))')"

failures=0
run_case() {
  local label="$1" module="$2" resolution="$3" type="$4" jest="$5"
  local dir="${WORK}/${label}"
  mkdir -p "${dir}/src"
  cat >"${dir}/package.json" <<JSON
{
  "name": "consumer-${label}",
  "private": true,
  "type": "${type}",
  "dependencies": {
    "@hoshinotatsuya/deps-guard": "file:${TARBALL}"
  },
  "devDependencies": {
    "@jest/globals": "30.2.0",
    "@types/jest": "30.0.0",
    "@types/node": "24.0.15",
    "jest": "30.2.0",
    "ts-jest": "29.4.5",
    "typescript": "5.9.3"
  }
}
JSON
  local resolution_line=""
  if [[ -n "${resolution}" ]]; then
    resolution_line="\"moduleResolution\": \"${resolution}\","
  fi
  cat >"${dir}/tsconfig.json" <<JSON
{
  "compilerOptions": {
    "module": "${module}",
    ${resolution_line}
    "target": "ES2023",
    "lib": ["ES2023"],
    "strict": true,
    "exactOptionalPropertyTypes": true,
    "esModuleInterop": true,
    "skipLibCheck": false,
    "types": ["jest", "node"],
    "noEmit": true
  },
  "include": ["src"]
}
JSON
  printf '%s\n' "${CONSUMER_TS}" >"${dir}/src/consumer.ts"
  if [[ "${type}" == "module" && "${resolution}" == "nodenext" ]]; then
    printf '%s' "${SPEC_TS}" | sed "s#'./consumer'#'./consumer.js'#" >"${dir}/src/consumer.spec.ts"
  else
    printf '%s' "${SPEC_TS}" >"${dir}/src/consumer.spec.ts"
  fi
  cat >"${dir}/jest.config.js" <<'JS'
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  maxWorkers: 2,
};
JS
  (cd "${dir}" && pnpm install --prefer-offline --silent >"${dir}/install.log" 2>&1) || {
    echo "${label}: install failed"; tail -5 "${dir}/install.log"; failures=$((failures + 1)); return
  }
  if (cd "${dir}" && node_modules/.bin/tsc -p tsconfig.json >"${dir}/tsc.log" 2>&1); then
    echo "${label}: tsc green"
  else
    echo "${label}: tsc RED"; head -8 "${dir}/tsc.log"; failures=$((failures + 1))
  fi
  local ok
  if [[ "${type}" == "module" ]]; then
    (cd "${dir}" && node --input-type=module -e "${RUNTIME_ESM}" "${NAMES_JSON}" >"${dir}/runtime.log" 2>&1) && ok=1 || ok=0
  else
    (cd "${dir}" && node --input-type=commonjs -e "${RUNTIME_CJS}" "${NAMES_JSON}" >"${dir}/runtime.log" 2>&1) && ok=1 || ok=0
  fi
  if [[ "${ok}" == 1 ]]; then
    echo "${label}: runtime of ${#ENTRIES[@]} entries green"
  else
    echo "${label}: entry runtime RED"; head -5 "${dir}/runtime.log"; failures=$((failures + 1))
  fi
  if [[ "${jest}" == "jest" ]]; then
    if (cd "${dir}" && node_modules/.bin/jest --maxWorkers=2 >"${dir}/jest.log" 2>&1); then
      echo "${label}: ts-jest green ($(grep -E '^Tests:' "${dir}/jest.log"))"
    else
      echo "${label}: ts-jest RED"; grep -E 'TS[0-9]+|Tests:' "${dir}/jest.log" | head -5; failures=$((failures + 1))
    fi
  fi
  run_cli "${label}" "${dir}"
}

# The installed CLI (`bin`) on a small npm project: a clean one gives code 0 and its own version in the report;
# with a new dependency without an allowance, code 1.
run_cli() {
  local label="$1" dir="$2" project="${2}/cli-project"
  mkdir -p "${project}"
  printf '{ "name": "cli-project", "private": true }\n' >"${project}/package.json"
  printf '{ "name": "cli-project", "lockfileVersion": 3, "requires": true, "packages": { "": { "name": "cli-project" } } }\n' \
    >"${project}/package-lock.json"
  printf '{ "dependencies": [] }\n' >"${project}/base.json"
  cat >"${project}/deps-guard.json" <<'JSON'
{
  "newDependencies": { "baseline": { "file": "base.json" } },
  "installScripts": { "othersBlockedBy": "CI installs with --ignore-scripts, checked in the configuration" },
  "sources": { "registries": ["https://registry.npmjs.org/"], "defaultRegistry": "https://registry.npmjs.org/" }
}
JSON
  local out code
  set +e
  out="$(cd "${project}" && "${dir}/node_modules/.bin/deps-guard" check --now 2026-01-01 2>&1)"; code=$?
  set -e
  if [[ "${code}" == 0 && "${out}" == *"deps-guard ${VERSION}"* && "${out}" == *"→ code 0"* ]]; then
    echo "${label}: CLI on a clean project gives code 0"
  else
    echo "${label}: CLI on a clean project RED (code ${code})"; echo "${out}" | tail -5; failures=$((failures + 1))
  fi
  printf '{ "name": "cli-project", "private": true, "dependencies": { "x": "1.0.0" } }\n' >"${project}/package.json"
  set +e
  out="$(cd "${project}" && "${dir}/node_modules/.bin/deps-guard" check --now 2026-01-01 2>&1)"; code=$?
  set -e
  if [[ "${code}" == 1 && "${out}" == *"[new-dependency/violation] x"* ]]; then
    echo "${label}: CLI with a new dependency gives code 1"
  else
    echo "${label}: CLI with a new dependency RED (code ${code})"; echo "${out}" | tail -5; failures=$((failures + 1))
  fi
}

# The installed CLI on real lockfiles of the latest managers (fixtures/latest and
# fixtures/yarn-berry-project/formats: npm 12.2.2, yarn 1.22.22, pnpm 12.21.0, yarn 4.13.0/4.14.1/4.18.1):
# every rule read the input (no "NOT READ", the code is not 2), the report named its lockfile.
run_latest() {
  local label="$1" dir="$2" fixture lockname project out code
  for fixture in latest/npm-12.2.2:package-lock.json latest/yarn-1.22.22:yarn.lock latest/pnpm-12.21.0:pnpm-lock.yaml \
    yarn-berry-project/formats/v8-yarn-4.13.0:yarn.lock yarn-berry-project/formats/v9-yarn-4.14.1:yarn.lock \
    yarn-berry-project/formats/v10-yarn-4.18.1:yarn.lock; do
    lockname="${fixture#*:}"; fixture="${fixture%%:*}"
    project="${dir}/latest-$(basename "${fixture}")"
    mkdir -p "${project}" && cp -R "${ROOT}/fixtures/${fixture}/." "${project}/"
    printf '{ "dependencies": [] }\n' >"${project}/base.json"
    cat >"${project}/deps-guard.json" <<'JSON'
{
  "newDependencies": { "baseline": { "file": "base.json" } },
  "sources": {
    "registries": ["https://registry.npmjs.org/", "https://registry.yarnpkg.com/", "http://127.0.0.1:48721/"],
    "defaultRegistry": "https://registry.npmjs.org/"
  }
}
JSON
    set +e
    out="$(cd "${project}" && "${dir}/node_modules/.bin/deps-guard" check --now 2026-11-17 2>&1)"; code=$?
    set -e
    if [[ "${code}" != 2 && "${out}" != *"NOT READ"* && "${out}" == *"deps-guard ${VERSION} — ${lockname}"* ]]; then
      echo "${label}: CLI on ${fixture} read by all rules (code ${code})"
    else
      echo "${label}: CLI on ${fixture} RED (code ${code})"; echo "${out}" | grep -E 'NOT READ|broken' | head -5
      failures=$((failures + 1))
    fi
  done
}

run_case commonjs commonjs node10 commonjs jest
run_latest commonjs "${WORK}/commonjs"
run_case node16 node16 node16 commonjs jest
run_case nodenext nodenext nodenext commonjs jest
run_case bundler-esm esnext bundler module tsc-only
run_case nodenext-esm nodenext nodenext module tsc-only

if [[ "${failures}" -gt 0 ]]; then
  echo "consumer matrix: ${failures} red"
  exit 1
fi
echo "consumer matrix: all green"
