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

  it('keeps balanced parentheses in link URLs and stops at the closing one', () => {
    const html = render('See [Daniels](https://en.wikipedia.org/wiki/Jack_Daniels_(coach)) (coach).');
    assert.match(html, /<a href="https:\/\/en\.wikipedia\.org\/wiki\/Jack_Daniels_\(coach\)"[^>]*>Daniels<\/a> \(coach\)\./);
  });

  it('formats link labels inline', () => {
    const html = render('[**Pace** `chart`](https://example.org/)');
    assert.match(html, /<a [^>]*><strong[^>]*>Pace<\/strong> <code[^>]*>chart<\/code><\/a>/);
  });

  it('does not let stray emphasis markers split links or code', () => {
    const html = render('Try _this [guide](https://example.org/run_) and *see `a*b`');
    assert.match(html, /<a href="https:\/\/example\.org\/run_"[^>]*>guide<\/a>/);
    assert.match(html, /<code[^>]*>a\*b<\/code>/);
    assert.doesNotMatch(html, /<em/);
  });

  it('keeps the coach’s numbering across paragraph breaks', () => {
    const html = render('1. Easy pace\n\n2. Long run\n3. Recovery');
    assert.match(html, /<ol start="1"[^>]*><li>Easy pace<\/li><\/ol>/);
    assert.match(html, /<ol start="2"[^>]*><li>Long run<\/li><li>Recovery<\/li>/);
  });
});
