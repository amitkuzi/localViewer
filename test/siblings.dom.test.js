import { describe, it, expect } from 'vitest';
import { viewableNames, neighbour, arrowStep } from '../src/siblings.js';

describe('viewableNames', () => {
  it('keeps supported files only, in Explorer order', () => {
    expect(viewableNames(['page10.png', 'x.exe', 'Page2.png', '.hidden.md', 'a.md', 'אב.md']))
      .toEqual(['a.md', 'Page2.png', 'page10.png', 'אב.md']);
  });
});

describe('neighbour', () => {
  const names = ['a.md', 'b.png', 'd.csv'];
  it('steps both ways', () => {
    expect(neighbour(names, 'a.md', 1)).toEqual({ name: 'b.png', index: 1, total: 3 });
    expect(neighbour(names, 'd.csv', -1).name).toBe('b.png');
  });
  it('wraps at both ends', () => {
    expect(neighbour(names, 'd.csv', 1).name).toBe('a.md');
    expect(neighbour(names, 'a.md', -1).name).toBe('d.csv');
  });
  it('ignores case when locating the current file', () => {
    expect(neighbour(names, 'B.PNG', 1).name).toBe('d.csv');
  });
  it('continues from where a deleted file used to be', () => {
    expect(neighbour(names, 'c.md', 1).name).toBe('d.csv');
    expect(neighbour(names, 'c.md', -1).name).toBe('b.png');
    expect(neighbour(names, 'z.md', 1).name).toBe('a.md');
    expect(neighbour(['b.png'], 'a.md', 1).name).toBe('b.png');
    expect(neighbour(['b.png'], 'a.md', -1).name).toBe('b.png');
  });
  it('returns null when there is nowhere to go', () => {
    expect(neighbour(['a.md'], 'a.md', 1)).toBeNull();
    expect(neighbour([], 'a.md', 1)).toBeNull();
  });
});

describe('arrowStep', () => {
  const press = (html, init = {}) => {
    document.body.innerHTML = html;
    const target = document.body.firstElementChild || document.body;
    let step;
    document.body.addEventListener('keydown', e => { step = arrowStep(e); }, { once: true });
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, ...init }));
    return step;
  };
  it('maps the arrows to a direction', () => {
    expect(press('')).toBe(1);
    expect(press('', { key: 'ArrowLeft' })).toBe(-1);
    expect(press('', { key: 'ArrowUp' })).toBe(0);
    expect(press('<button>x</button>')).toBe(1);
  });
  it('leaves typing, form fields and shortcuts alone', () => {
    for (const el of ['<textarea></textarea>', '<select></select>', '<input type="color">']) {
      expect(press(el)).toBe(0);
    }
    expect(press('', { altKey: true })).toBe(0);
    expect(press('', { ctrlKey: true })).toBe(0);
  });
  it('lets a focused wide table scroll sideways', () => {
    document.body.innerHTML = '<div tabindex="0"></div>';
    const target = document.body.firstElementChild;
    Object.defineProperty(target, 'scrollWidth', { value: 900 });
    Object.defineProperty(target, 'clientWidth', { value: 300 });
    expect(arrowStep({ key: 'ArrowRight', target })).toBe(0);
  });
});
