// Renders a line diff (shared by Format and Compare).
import { escapeHtml as esc } from '../../shared/utils.js';

export function diffStats(ops) {
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === 'ins') added++;
    else if (op.type === 'del') removed++;
  }
  return { added, removed, same: ops.length - added - removed };
}

const line = (cls, a, b, mark, text) =>
  `<div class="diff-line ${cls}"><span class="diff-ln">${a}</span><span class="diff-ln">${b}</span><span class="diff-mark">${mark}</span><span class="diff-text">${esc(text)}</span></div>`;

function unified(ops, aLines, bLines) {
  let a = 0;
  let b = 0;
  return ops.map(op => {
    if (op.type === 'eq') return line('', ++a, ++b, ' ', aLines[op.a]);
    if (op.type === 'del') return line('diff-del', ++a, '', '−', aLines[op.a]);
    return line('diff-add', '', ++b, '+', bLines[op.b]);
  }).join('');
}

function split(ops, aLines, bLines) {
  // A removal directly followed by an addition is one changed line: show them side by side.
  const rows = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op.type === 'eq') rows.push([{ text: aLines[op.a] }, { text: bLines[op.b] }]);
    else if (op.type === 'del' && ops[i + 1]?.type === 'ins') {
      rows.push([{ text: aLines[op.a], cls: 'diff-del', mark: '−' }, { text: bLines[ops[i + 1].b], cls: 'diff-add', mark: '+' }]);
      i++;
    } else if (op.type === 'del') rows.push([{ text: aLines[op.a], cls: 'diff-del', mark: '−' }, null]);
    else rows.push([null, { text: bLines[op.b], cls: 'diff-add', mark: '+' }]);
  }
  let a = 0;
  let b = 0;
  const cell = (side, n) => side
    ? `<div class="diff-cell ${side.cls || ''}"><span class="diff-ln">${n}</span><span class="diff-mark">${side.mark || ' '}</span><span class="diff-text">${esc(side.text)}</span></div>`
    : '<div class="diff-cell diff-empty"></div>';
  return rows.map(([left, right]) =>
    `<div class="diff-row">${cell(left, left ? ++a : '')}${cell(right, right ? ++b : '')}</div>`).join('');
}

/** mode: 'split' | 'unified'. Every line is escaped: this is document text. */
export function renderDiff(container, { ops, aLines, bLines }, mode = 'unified') {
  const { added, removed } = diffStats(ops);
  if (!added && !removed) {
    container.innerHTML = '<p class="panel-note">No differences.</p>';
    return;
  }
  container.innerHTML = `<div class="diff diff-${mode}">${mode === 'split' ? split(ops, aLines, bLines) : unified(ops, aLines, bLines)}</div>`;
  // Start at the first change, with a few lines of what precedes it.
  const first = container.querySelector('.diff-add, .diff-del');
  const row = first?.closest('.diff-row, .diff-line');
  if (row) container.scrollTop = Math.max(0, row.offsetTop - container.offsetTop - 60);
}

export function toPatch({ ops, aLines, bLines }, from = 'original', to = 'modified') {
  const lines = [`--- ${from}`, `+++ ${to}`];
  for (const op of ops) {
    if (op.type === 'eq') lines.push(' ' + aLines[op.a]);
    else if (op.type === 'del') lines.push('-' + aLines[op.a]);
    else lines.push('+' + bLines[op.b]);
  }
  return lines.join('\n') + '\n';
}
