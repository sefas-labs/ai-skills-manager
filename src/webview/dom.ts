/* Tiny DOM helpers shared by the dashboard views. Every value is inserted with
 * textContent or as an attribute, never as HTML. */
import type { Issue } from '../core/types';

export type Child = Node | string | number | null | undefined | false | Child[];
export type Props = Record<string, unknown> | null;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = String(v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      else if (k === 'value') (el as HTMLInputElement).value = String(v);
      else if (k === 'checked') (el as HTMLInputElement).checked = !!v;
      else if (k === 'disabled') (el as HTMLButtonElement).disabled = !!v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  add(el, children);
  return el;
}

export function add(el: Node, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) add(el, c);
    else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
}

export function chip(text: string, kind = '', title?: string) {
  return h('span', { class: `chip ${kind}`, title }, text);
}

export function sevIcon(sev: string) {
  const map: Record<string, string> = { error: '●', high: '●', warning: '▲', info: 'ℹ' };
  return h('span', { class: `sev sev-${sev}`, 'aria-label': sev }, map[sev] ?? '•');
}

export function issueList(issues: Issue[]) {
  if (!issues.length) return h('p', { class: 'muted' }, 'No problems found.');
  return h('ul', { class: 'issues' }, issues.map((i) => h('li', null, sevIcon(i.severity), h('span', null, i.message))));
}

export function button(label: string, onClick: () => void, opts: { kind?: 'primary' | 'secondary' | 'danger' | 'link'; disabled?: boolean; title?: string } = {}) {
  return h('button', { class: `btn ${opts.kind ?? 'secondary'}`, onClick, disabled: opts.disabled, title: opts.title, type: 'button' }, label);
}
