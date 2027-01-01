import { describe, expect, it } from 'vitest';
import { inline, parseAnswer, targetOf } from './tara';

const ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
describe('Tara answers', () => {
  it('turns a lead link and a page link into app addresses, and nothing else', () => {
    expect(targetOf(`lead-${ID}`)).toBe(`/leads/${ID}`); expect(targetOf('leads')).toBe('/leads'); expect(targetOf('timeline')).toBe('/timeline');
    for (const bad of ['lead-1', 'lead-../../x', 'javascript:alert(1)', 'constructor', '__proto__', 'toString', 'https://evil.test', 'lead-' + ID + 'x']) expect(targetOf(bad)).toBeNull();
  });
  it('shows an unknown link as its words only', () => {
    expect(inline('See [Asha](#lead-1) and [x](#settings)')).toEqual([{ kind: 'text', text: 'See ' }, { kind: 'text', text: 'Asha' }, { kind: 'text', text: ' and ' }, { kind: 'text', text: 'x' }]);
  });
  it('does not treat other links or html as links', () => {
    const p = inline('[click](https://evil.test) <a href="x">y</a> [z](javascript:1)');
    expect(p.every((x) => x.kind === 'text')).toBe(true);
  });
  it('reads bold, links, paragraphs and lists', () => {
    const b = parseAnswer(`**Hot leads: 2**\n- [Asha](#lead-${ID}) · Qualified\n- Ravi · New lead\n\nOpen [Leads](#leads).`);
    expect(b).toHaveLength(3);
    expect(b[0]).toEqual({ kind: 'p', pieces: [{ kind: 'bold', text: 'Hot leads: 2' }] });
    expect(b[1]).toMatchObject({ kind: 'list' }); expect((b[1] as any).items).toHaveLength(2);
    expect((b[1] as any).items[0][0]).toEqual({ kind: 'link', text: 'Asha', href: `/leads/${ID}` });
    expect(b[2]).toEqual({ kind: 'p', pieces: [{ kind: 'text', text: 'Open ' }, { kind: 'link', text: 'Leads', href: '/leads' }, { kind: 'text', text: '.' }] });
  });
  it('copes with empty text and stray markers', () => { expect(parseAnswer('')).toEqual([]); expect(parseAnswer('**open')).toEqual([{ kind: 'p', pieces: [{ kind: 'text', text: '**open' }] }]); });
});
