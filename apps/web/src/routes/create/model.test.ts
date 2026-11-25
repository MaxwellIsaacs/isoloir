import { describe, expect, it, vi } from 'vitest';
import { applyPaste, duplicateOptions, emptyForm, isReady, loadDraft, saveDraft, splitPaste } from './model';

// The package entry points need the build; read the source module instead.
vi.mock('@sealed/protocol/core', () => import('../../../../../packages/protocol/src/core/index.js'));

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  };
}

describe('create form model', () => {
  it('model splits pasted lines and trims surplus empty options', () => {
    expect(splitPaste('one')).toBeNull();
    expect(splitPaste('a\n\n b \r\nc')).toEqual(['a', 'b', 'c']);
    expect(applyPaste(['', ''], 0, ['a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
    expect(applyPaste(['x', ''], 0, ['a', 'b'])).toEqual(['x', 'a', 'b']);
    expect(applyPaste(['', ''], 1, ['a', 'b'])).toEqual(['', 'a', 'b']);
  });

  it('model is ready with a question and two options only', () => {
    const f = emptyForm();
    expect(isReady(f)).toBe(false);
    f.questions[0]!.prompt = 'Q';
    f.questions[0]!.options = ['a', ' '];
    expect(isReady(f)).toBe(false);
    f.questions[0]!.options = ['a', 'b'];
    expect(isReady(f)).toBe(true);
  });

  it('model finds duplicate options ignoring case and space', () => {
    expect(duplicateOptions(['Tea', 'tea ', ''])).toBe('tea');
    expect(duplicateOptions(['a', 'b'])).toBeNull();
  });

  it('model draft round trips and ignores junk', () => {
    const s = memory();
    const f = emptyForm();
    f.questions[0]!.prompt = 'Hello';
    saveDraft(f, s);
    expect(loadDraft(s)).toEqual(f);
    s.setItem('sealed/v1/draft', '{"questions":[{"prompt":1}]}');
    expect(loadDraft(s)).toBeNull();
    s.setItem('sealed/v1/draft', 'not json');
    expect(loadDraft(s)).toBeNull();
  });
});
