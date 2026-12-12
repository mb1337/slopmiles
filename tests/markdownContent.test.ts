import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownContent } from '../src/components/MarkdownContent.js';

function render(content: string) {
  return renderToStaticMarkup(createElement(MarkdownContent, { content }));
}

describe('coach Markdown', () => {
  it('renders named web citations alongside emphasis, without interpreting HTML', () => {
    const html = render('**Read [A & B](https://example.org/run)** and [<tips>](http://coach.lan/).');
    assert.match(html, /<strong[^>]*>Read <a href="https:\/\/example\.org\/run"[^>]*>A &amp; B<\/a><\/strong>/);
    assert.match(html, /<a href="http:\/\/coach\.lan\/"[^>]*>&lt;tips&gt;<\/a>/);
    assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  });

  it('leaves non-web schemes, relative links, images and code inert', () => {
    const html = render([
      '[local](/settings)',
      '[file](file:///plan)',
      '[script](javascript:alert(1))',
      '![image](https://example.org/image.png)',
      '`[code](https://example.org/)`',
    ].join(' '));
    assert.doesNotMatch(html, /<a |<img /);
    assert.match(html, /<code /);
  });

  it('keeps the coach’s numbering across paragraph breaks', () => {
    const html = render('1. Easy pace\n\n2. Long run\n3. Recovery');
    assert.match(html, /<ol start="1"[^>]*><li>Easy pace<\/li><\/ol>/);
    assert.match(html, /<ol start="2"[^>]*><li>Long run<\/li><li>Recovery<\/li>/);
  });
});
