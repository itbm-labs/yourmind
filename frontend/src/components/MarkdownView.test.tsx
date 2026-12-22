import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownView } from './MarkdownView';

const render = (content: string) =>
  renderToStaticMarkup(<MarkdownView content={content} onOpenUrl={() => {}} />);

describe('MarkdownView headings', () => {
  it('keeps a hash that belongs to the text', () => {
    expect(render('# C#')).toContain('>C#<');
  });

  it('drops a closing run of hashes', () => {
    expect(render('## Title ##')).toContain('>Title<');
  });
});
