// This file is dual licensed under the terms of the Apache License, Version
// 2.0, and the BSD License. See the LICENSE file in the root of this repository
// for complete details.

import * as Operator from './operator.js';
import { VERSION_PATTERN, explain as explainVersion } from './version.js';

const RANGE_PATTERN = [
  '(?<operator>(===|~=|==|!=|<=|>=|<|>))',
  '\\s*',
  '(',
  /*  */ '(?<version>(?:' + VERSION_PATTERN.replace(/\?<\w+>/g, '?:') + '))',
  /*  */ '(?<prefix>\\.\\*)?',
  /*  */ '|',
  /*  */ '(?<legacy>[^,;\\s)]+)',
  ')',
].join('');

export { RANGE_PATTERN, parse, satisfies, filter, validRange, maxSatisfying, minSatisfying };

const isEqualityOperator = (op) => ['==', '!=', '==='].includes(op);

const rangeRegex = new RegExp('^' + RANGE_PATTERN + '$', 'i');

function parse(ranges) {
  if (!ranges.trim()) {
    return [];
  }

  const specifiers = ranges
    .split(',')
    .map((range) => rangeRegex.exec(range.trim()) || {})
    .map(({ groups }) => {
      if (!groups) {
        return null;
      }

      let { ...spec } = groups;
      const { operator, version, prefix, legacy } = groups;

      if (version) {
        spec = { ...spec, ...explainVersion(version) };
        if (operator === '~=') {
          if (spec.release.length < 2) {
            return null;
          }
        }
        if (!isEqualityOperator(operator) && spec.local) {
          return null;
        }

        if (prefix) {
          if (!isEqualityOperator(operator) || spec.dev || spec.local) {
            return null;
          }
        }
      }
      if (legacy && operator !== '===') {
        return null;
      }

      return spec;
    });

  if (specifiers.filter(Boolean).length !== specifiers.length) {
    return null;
  }

  return specifiers;
}

function filter(versions, specifier, options = {}) {
  const filtered = pick(versions, specifier, options);
  if (filtered.length === 0 && options.prereleases === undefined) {
    return pick(versions, specifier, { prereleases: true });
  }
  return filtered;
}

function maxSatisfying(versions, range, options) {
  const found = filter(versions, range, options).sort(Operator.compare);
  return found.length === 0 ? null : found[found.length - 1];
}

function minSatisfying(versions, range, options) {
  const found = filter(versions, range, options).sort(Operator.compare);
  return found.length === 0 ? null : found[0];
}

function pick(versions, specifier, options) {
  const parsed = parse(specifier);

  if (!parsed) {
    return [];
  }

  return versions.filter((version) => {
    const explained = explainVersion(version);

    if (!parsed.length) {
      return explained && !(explained.is_prerelease && !options.prereleases);
    }

    return parsed.reduce((pass, spec) => {
      if (!pass) {
        return false;
      }
      return contains({ ...spec, ...options }, { version, explained });
    }, true);
  });
}

function satisfies(version, specifier, options = {}) {
  const filtered = pick([version], specifier, options);

  return filtered.length === 1;
}

function arrayStartsWith(array, prefix) {
  if (prefix.length > array.length) {
    return false;
  }

  for (let i = 0; i < prefix.length; i += 1) {
    if (prefix[i] !== array[i]) {
      return false;
    }
  }

  return true;
}

// The pre-releases of V are the dev releases of V's own release, pre-release and
// post-release segments, so `<1.0.post1` still matches `1.0rc1` but not
// `1.0.post1.dev1`. Nothing is excluded when V is itself a pre-release.
function excludedByLessThan(explained, spec) {
  if (!explained.is_prerelease || spec.is_prerelease) {
    return false;
  }
  if (!spec.is_postrelease) {
    return true;
  }
  return explained.is_devrelease && !explained.pre && explained.post === spec.post;
}

// The post-releases of V share V's release and pre-release segments, so
// `>1.0a1` still matches `1.0.post1` but not `1.0a1.post1`. Nothing is excluded
// when V is itself a post-release or a dev release.
function excludedByGreaterThan(explained, spec) {
  if (!explained.is_postrelease || spec.is_postrelease || spec.is_devrelease) {
    return false;
  }
  return (explained.pre ? explained.pre.join('') : '') === (spec.pre ? spec.pre.join('') : '');
}

function contains(specifier, input) {
  const { explained } = input;
  let { version } = input;
  const { ...spec } = specifier;

  if (spec.prereleases === undefined) {
    spec.prereleases = spec.is_prerelease;
  }

  if (explained && explained.is_prerelease && !spec.prereleases) {
    return false;
  }

  if (spec.operator === '~=') {
    let compatiblePrefix = spec.release.slice(0, -1).concat('*').join('.');
    if (spec.epoch) {
      compatiblePrefix = spec.epoch + '!' + compatiblePrefix;
    }
    return satisfies(version, `>=${spec.version}, ==${compatiblePrefix}`, {
      prereleases: spec.prereleases,
    });
  }

  if (spec.prefix) {
    const isMatching =
      explained.epoch === spec.epoch && arrayStartsWith(explained.release, spec.release);
    const isEquality = spec.operator !== '!=';
    return isEquality ? isMatching : !isMatching;
  }

  if (explained && explained.local && spec.version) {
    // Ignore candidate local labels only when the specifier itself is public.
    if (spec.operator !== '===' && !spec.local) {
      version = explained.public;
      spec.version = explainVersion(spec.version).public;
    }
  }

  // https://peps.python.org/pep-0440/#exclusive-ordered-comparison
  // `<V` excludes pre-releases of V unless V is a pre-release itself, and
  // `>V` excludes post-releases of V unless V is a post-release itself.
  // Candidate local labels were already stripped above, so `>V` excludes the
  // local versions of V by comparing equal to V.
  if (
    explained &&
    (spec.operator === '<' || spec.operator === '>') &&
    Operator.eq(explained.base_version, spec.base_version)
  ) {
    if (spec.operator === '<' && excludedByLessThan(explained, spec)) {
      return false;
    }
    if (spec.operator === '>' && excludedByGreaterThan(explained, spec)) {
      return false;
    }
  }

  // TODO: fix me?
  // oxlint-disable-next-line import/namespace
  const op = Operator[spec.operator];
  return op(version, spec.version || spec.legacy);
}

function validRange(specifier) {
  return Boolean(parse(specifier));
}
