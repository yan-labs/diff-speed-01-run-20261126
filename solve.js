// A faster drop-in for makefun-diff 1.0.0.
//
// run(input) returns exactly the patch makefun-diff 1.0.0 returns for
// { old, new }: its header line, its hunks, its choice between equally short
// edit scripts. The speed comes from how the search is run, not from a
// different answer:
//
//   - every distinct line is interned once to a small integer, so the whole
//     search compares integers in typed arrays instead of re-comparing
//     strings;
//   - Myers's greedy search stores one Int32Array per edit distance d, the
//     furthest old-line count reached on each diagonal, instead of a heap of
//     path objects with linked histories; the script is rebuilt afterwards by
//     walking those arrays back down, replaying the same choice at every
//     step (furthest into the old text wins, a deletion wins a tie);
//   - the common prefix and suffix are trimmed up front, and identical
//     texts short-circuit to the header line alone.
//
// No dependencies, no I/O, no state kept between calls.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** How many lines a text holds: one per "\n", plus a last line without one. */
function countLines(text) {
  let n = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++;
  if (text.length > 0 && !text.endsWith('\n')) n++;
  return n;
}

/**
 * A text's lines. A text is cut after every "\n" (the only separator); the
 * last line, when the text does not end in one, is a line too, and the empty
 * text has no lines. Each line keeps its "\n" except such a last line.
 */
function tokenize(text) {
  if (text === '') return [];
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = new Array(last + (parts[last] !== '' ? 1 : 0));
  for (let i = 0; i < last; i++) lines[i] = parts[i] + '\n';
  if (parts[last] !== '') lines[last] = parts[last];
  return lines;
}

/** The lines' integer ids, interned through one shared map. */
function intern(lines, ids) {
  const out = new Int32Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = ids.size;
      ids.set(s, id);
    }
    out[i] = id;
  }
  return out;
}

/**
 * The edit runs between the two slices a[0..n) and b[0..m): [{ kind, count }]
 * in order, kinds KEEP / DELETE / INSERT, consecutive runs of one kind
 * merged. This is Myers's greedy search with makefun-diff's rule: from the
 * first lines, for d edits and each diagonal k, the furthest point a path of
 * d edits reaches is one old line past the (d-1)-point on k-1 (a deletion) or
 * one new line past the (d-1)-point on k+1 (an insertion), whichever lies
 * further into the old text, the deletion when both reach one point; a move
 * past either text's end is no candidate; no edge diagonal is pruned; from
 * that point the path follows every run of lines equal in both as far as it
 * goes; the first path to reach both ends is the script.
 *
 * The forward pass keeps, per d, one Int32Array V where V[i] is one more
 * than the old-line count reached on diagonal k = 2i - d (0 when that
 * diagonal is unreachable at this d). The script is then rebuilt by walking
 * the Vs back down and replaying the same choice at each step, which
 * reproduces the same path the linked-history search would have kept.
 */
function editRuns(a, b, n, m) {
  if (n === 0) return m === 0 ? [] : [{ kind: INSERT, count: m }];
  if (m === 0) return [{ kind: DELETE, count: n }];

  const vs = [];
  // d = 0: the snake from the first lines on diagonal 0.
  const v0 = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) {
    x++;
    y++;
  }
  v0[0] = x + 1;
  vs.push(v0);
  if (x === n && y === m) return [{ kind: KEEP, count: n }];

  let D = -1;
  let K = 0;
  let X = 0;
  for (let d = 1; ; d++) {
    const prev = vs[d - 1];
    const cur = new Int32Array(d + 1);
    vs.push(cur);
    let done = false;
    // remS is one more than the old-line count of the (d-1)-point on k - 1
    // (0 when there is none); it is also the addS of the previous step, so
    // each diagonal is read once. addS is the same for k + 1.
    let remS = 0;
    let addLimit = m - d + 1;
    for (let i = 0, k = -d; i <= d; i++, k += 2, addLimit += 2) {
      const addS = i < d ? prev[i] : 0;
      const canRemove = remS !== 0 && remS <= n;
      const canAdd = addS !== 0 && addS <= addLimit;
      if (!canRemove && !canAdd) {
        remS = addS;
        continue;
      }
      // Deletion wins when it reaches at least as far into the old text.
      let xx;
      if (canRemove && (!canAdd || remS >= addS - 1)) xx = remS;
      else xx = addS - 1;
      let yy = xx - k;
      while (xx < n && yy < m && a[xx] === b[yy]) {
        xx++;
        yy++;
      }
      cur[i] = xx + 1;
      if (xx === n && yy === m) {
        D = d;
        K = k;
        X = xx;
        done = true;
        break;
      }
      remS = addS;
    }
    if (done) break;
  }

  // Walk the stored arrays back down: at each d the step into (x, k) was the
  // same choice the forward pass made there, and the snake before it is the
  // equal run from the step's landing point up to (x, k).
  const rev = [];
  x = X;
  let k = K;
  for (let d = D; d >= 1; d--) {
    const i = (k + d) >> 1;
    const prev = vs[d - 1];
    const remS = i > 0 ? prev[i - 1] : 0;
    const addS = i < d ? prev[i] : 0;
    const canRemove = remS !== 0 && remS <= n;
    const canAdd = addS !== 0 && addS <= m + k + 1;
    const del = canRemove && (!canAdd || remS >= addS - 1);
    const xPre = del ? remS : addS - 1;
    const snake = x - xPre;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    if (del) {
      rev.push({ kind: DELETE, count: 1 });
      x = xPre - 1;
      k = k - 1;
    } else {
      rev.push({ kind: INSERT, count: 1 });
      x = xPre;
      k = k + 1;
    }
  }
  if (x > 0) rev.push({ kind: KEEP, count: x });

  const runs = [];
  for (let j = rev.length - 1; j >= 0; j--) {
    const r = rev[j];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/**
 * The patch of the two texts' lines from the runs: a first line
 * "makefun-diff/1 old=<N> new=<M> hunks=<H> deleted=<D> inserted=<I>", then
 * each hunk, "@ <os> <ol> <ns> <nl>" and one line per line it covers. Each
 * run of changes lists its deletions before its insertions and shows up to 3
 * kept lines before and after it; two runs at most 6 kept lines apart share
 * a hunk. Identical texts are the first line alone.
 */
function buildPatch(aLines, bLines, runs, n, m) {
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * 3) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aLines[at]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input { old, new }. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;
  if (oldText === newText) {
    const n = countLines(oldText);
    return `makefun-diff/1 old=${n} new=${n} hunks=0 deleted=0 inserted=0\n`;
  }
  const aLines = tokenize(oldText);
  const bLines = tokenize(newText);
  const n = aLines.length;
  const m = bLines.length;

  const ids = new Map();
  const a = intern(aLines, ids);
  const b = intern(bLines, ids);

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const mid = editRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix), n - prefix - suffix, m - prefix - suffix);
  for (const r of mid) runs.push(r);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  return buildPatch(aLines, bLines, runs, n, m);
}
