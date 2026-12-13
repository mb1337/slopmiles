// Writes the shared primary-nav icons (shared/navIcons.ts) into the iOS asset catalog as
// template SVG image sets, so the native tab bar draws the same icons as the web nav.
// Run after changing shared/navIcons.ts: `npm run icons:ios`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAV_ICON_IDS, navIconSvg } from '../shared/navIcons.ts';

const catalog = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../ios/SlopMiles/Assets.xcassets',
);

for (const id of NAV_ICON_IDS) {
  const name = `NavIcon-${id}`;
  const dir = path.join(catalog, `${name}.imageset`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.svg`), navIconSvg(id));
  const contents = {
    images: [{ filename: `${name}.svg`, idiom: 'universal' }],
    info: { author: 'xcode', version: 1 },
    properties: {
      'preserves-vector-representation': true,
      'template-rendering-intent': 'template',
    },
  };
  fs.writeFileSync(path.join(dir, 'Contents.json'), `${JSON.stringify(contents, null, 2)}\n`);
  console.log(`wrote ${path.relative(process.cwd(), dir)}`);
}
