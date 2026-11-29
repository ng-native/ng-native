/**
 * A box's background of one image, as Taiga UI's examples write a wallpaper behind a surface:
 * `background: url('/assets/wallpaper.jpg'); background-size: cover`. Native paints gradients
 * alone as a background, so the image is drawn as the platform's image under what the box holds.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Component, signal } from '@angular/core';
import {
  cleanup,
  compileCss,
  render,
  screen,
  settle,
  type FakeFabricNode,
} from '@ng-native/testing';
import { GradientText } from '@ng-native/components';
import { provideWebCompat } from './index.ts';

const SHEET = `
  .wall { background: url('/assets/wall.jpg') center / cover no-repeat; padding: 8px }
  .contain { background-image: url(pic.png); background-size: contain }
  .stretch { background: url(pic.png) 0 0 / 100% 100% no-repeat }
  .tile { background-image: url(tile.png) }
  .alone { background: url(pic.png) no-repeat }
  .wall > :first-child { opacity: 0.5 }
  .pane:empty { background: url(pic.png) }
  .inset { background: url(pic.png); top: 20px; left: 4px }
  .moved { position: relative; top: 20px; background: url(pic.png) }
  .off { background-image: none }
  .bare { background: url(pic.png); background: red }
  .tinted { color: blue; background: url(pic.png) currentColor }
  .sized { background: url(pic.png) 0 0 / 20px 20px no-repeat }
  .cornered { background: url(pic.png) left 10% top / contain no-repeat }
  .middled { background: url(pic.png) center / contain no-repeat }
  .tiled { background: url(pic.png) 0 0 repeat }
  .across { background: url(pic.png) center no-repeat repeat }
  .down { background: url(pic.png) center repeat no-repeat }
  .contained { background: url(pic.png) center / contain repeat-x }
  .rounded { background: url(pic.png) 0 0 / auto round }
  .spaced { background: url(pic.png) 0 0 space repeat }
  .drawn { background: url(pic.png) }
  .kept { background-image: url(pic.png) !important }
  :root { --fade: linear-gradient(to top, red, blue) }
`;

@Component({
  selector: 'x-walls',
  template: `
    <div testID="wall" [class.wall]="walled()"><span>Over the wall</span></div>
    <div testID="contain" class="contain"></div>
    <div testID="stretch" class="stretch"></div>
    <div testID="tile" class="tile"></div>
    <div testID="alone" class="alone"></div>
    <div testID="pane" class="pane"></div>
    <div testID="inset" class="inset"></div>
    <div testID="moved" class="moved"></div>
    <div testID="off" class="tile off"></div>
    <div testID="bare" class="bare"></div>
    <div testID="tinted" class="tinted"></div>
  `,
})
class Walls {
  readonly walled = signal(true);
}

@Component({
  selector: 'x-pair',
  template: `
    <div testID="first" [class.wall]="on()"></div>
    <div testID="second" [class.wall]="on()"></div>
  `,
})
class Pair {
  readonly on = signal(false);
}

@Component({ selector: 'x-sized', template: '<div testID="sized" class="sized"></div>' })
class Sized {}

@Component({
  selector: 'x-placed',
  template: `
    <div testID="cornered" class="cornered"></div>
    <div testID="middled" class="middled"></div>
    <div testID="tiled" class="tiled"></div>
    <div testID="across" class="across"></div>
    <div testID="down" class="down"></div>
  `,
})
class Placed {}

const TICK =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M20 6 9 17"/></svg>';

@Component({
  selector: 'x-masked',
  template: '<div testID="masked" class="pictured" [class.masked]="masked()"></div>',
})
class Masked {
  readonly masked = signal(true);
}

@Component({
  selector: 'x-contained',
  template: `
    <div testID="repeated" class="contained"></div>
    <div testID="once" class="middled"></div>
  `,
})
class Contained {}

@Component({
  selector: 'x-rounded',
  template: `
    <div testID="rounded" class="rounded"></div>
    <div testID="spaced" class="spaced"></div>
  `,
})
class Rounded {}

@Component({
  selector: 'x-drawing',
  template: `
    <svg testID="drawing" class="drawn" viewBox="0 0 24 24">
      <g testID="group" class="drawn"><path testID="shape" class="drawn" d="M20 6 9 17" /></g>
    </svg>
  `,
})
class Drawing {}

@Component({
  selector: 'x-lettered',
  imports: [GradientText],
  template: '<gradient-text testID="letters" [class.drawn]="on()">Week</gradient-text>',
})
class Lettered {
  readonly on = signal(true);
}

@Component({
  selector: 'x-own',
  template: `
    <div testID="image" class="drawn" [style.background-image]="image()"></div>
    <div testID="whole" class="drawn" [style.background]="whole()"></div>
    <div testID="script" class="drawn"></div>
    <div testID="kept" class="kept" [style.background-image]="image()"></div>
  `,
})
class Own {
  readonly image = signal<string | null>(null);
  readonly whole = signal<string | null>(null);
}

afterEach(cleanup);

async function page() {
  const app = await render(Walls, {
    providers: [provideWebCompat({ url: 'https://example.com/app/page' })],
    globalStyles: compileCss(SHEET, 'global', { generated: true } as object) as never,
  });
  await settle();
  return app.instance;
}

const engineOf = (id: string) =>
  (globalThis as { document?: any }).document.querySelector(`[testID="${id}"]`).engine;

const imageIn = (id: string): FakeFabricNode | undefined =>
  screen.getByTestId(id).children.find((child) => child.viewName === 'Image');

describe('a background of one image', () => {
  it('is the platform image under what the box holds, from the address resolved', async () => {
    await page();
    const wall = screen.getByTestId('wall');
    const [image, words] = wall.children;
    assert.equal(image!.viewName, 'Image');
    assert.deepEqual(image!.props['source'], [{ uri: 'https://example.com/assets/wall.jpg' }]);
    assert.equal(image!.props['resizeMode'], 'cover');
    const style = image!.props as Record<string, unknown>;
    assert.deepEqual(
      [style['position'], style['top'], style['left'], style['right'], style['bottom']],
      ['absolute', 0, 0, 0, 0],
    );
    assert.equal(style['zIndex'], -2147483647, 'under a box a rule sets below the rest');
    assert.equal(words!.viewName, 'Paragraph');
    // The box holds it, and paints no key a native view does not read.
    assert.equal(wall.props['position'], 'relative');
    assert.equal(wall.props['backgroundUrl'], undefined);
  });

  it('fills the box as its size and repeat say', async () => {
    await page();
    assert.equal(imageIn('contain')!.props['resizeMode'], 'contain');
    assert.equal(imageIn('stretch')!.props['resizeMode'], 'stretch');
    assert.equal(imageIn('tile')!.props['resizeMode'], 'repeat');
    assert.equal(imageIn('alone')!.props['resizeMode'], 'center');
    // Against the page's address, as an `<img>`'s is.
    const [{ uri }] = imageIn('tile')!.props['source'] as { uri: string }[];
    assert.match(uri, /^https:\/\/example\.com\/app\/.*tile\.png$/);
  });

  it('goes once the box has no background image', async () => {
    const walls = await page();
    walls.walled.set(false);
    await settle();
    assert.equal(imageIn('wall'), undefined);
    walls.walled.set(true);
    await settle();
    assert.equal(imageIn('wall')!.props['resizeMode'], 'cover');
  });
});

describe('a background image drawn in a box', () => {
  it('is no child of the box to :empty or :first-child', async () => {
    await page();
    const before = engineOf('pane').stats.commits;
    await settle();
    await settle();
    // Drawn once, and not taken away again by :empty no longer matching.
    assert.equal(imageIn('pane')!.props['resizeMode'], 'repeat');
    assert.equal(engineOf('pane').stats.commits, before);
    const words = screen.getByTestId('wall').children[1]!;
    assert.equal(words.props['opacity'], 0.5);
  });

  it('leaves a static box static to what places it, and a relative one moved', async () => {
    await page();
    const inset = screen.getByTestId('inset').props;
    assert.deepEqual(
      [inset['position'], inset['top'], inset['left']],
      ['relative', undefined, undefined],
    );
    const moved = screen.getByTestId('moved').props;
    assert.deepEqual([moved['position'], moved['top']], ['relative', 20]);
  });

  it("keeps the insets of a static box an engine's override makes relative", async () => {
    await page();
    const node = (globalThis as { document?: any }).document.querySelector('[testID="inset"]');
    node.engine.setProp(node, 'styleOverride', { position: 'relative' });
    await settle();
    const inset = screen.getByTestId('inset').props;
    assert.deepEqual([inset['position'], inset['top'], inset['left']], ['relative', 20, 4]);
  });

  it('is not drawn under a mask, which is said, and is drawn once the mask goes', async () => {
    const said: string[] = [];
    const warn = console.warn;
    console.warn = (message: string) => void said.push(message);
    try {
      const css =
        '.pictured { background: url(pic.png) red } .masked { mask-image: ' +
        `url("data:image/svg+xml;charset=UTF-8,${encodeURIComponent(TICK)}") }`;
      const app = await render(Masked, {
        providers: [provideWebCompat({ url: 'https://example.com/app/page' })],
        globalStyles: compileCss(css, 'global', { generated: true } as object) as never,
      });
      await settle();
      await settle();
      assert.equal(imageIn('masked'), undefined);
      assert.ok(said.some((message) => /background image under it is not drawn/.test(message)));
      app.instance.masked.set(false);
      await settle();
      await settle();
      assert.ok(imageIn('masked'));
    } finally {
      console.warn = warn;
    }
  });

  it('goes with a later background of no url(), in another rule or the same one', async () => {
    await page();
    assert.equal(imageIn('off'), undefined);
    assert.equal(imageIn('bare'), undefined);
    assert.equal(screen.getByTestId('bare').props['backgroundColor'], 'rgb(255, 0, 0)');
  });

  it("keeps a colour of currentColor beside it as the box's colour", async () => {
    await page();
    assert.ok(imageIn('tinted'));
    assert.equal(screen.getByTestId('tinted').props['backgroundColor'], 'rgb(0, 0, 255)');
  });

  it('says where a size in points is not read', async () => {
    const said: string[] = [];
    const warn = console.warn;
    console.warn = (message: string) => void said.push(message);
    try {
      await render(Sized, {
        providers: [provideWebCompat({ url: 'https://example.com/app/page' })],
        globalStyles: compileCss(SHEET, 'global', { generated: true } as object) as never,
      });
      await settle();
    } finally {
      console.warn = warn;
    }
    assert.equal(imageIn('sized')!.props['resizeMode'], 'center');
    assert.equal(said.filter((one) => /background-size/.test(one)).length, 1, said.join('\n'));
  });

  it('says where a position, or a repeat on one axis alone, is not drawn', async () => {
    const said: string[] = [];
    const warn = console.warn;
    console.warn = (message: string) => void said.push(message);
    try {
      await render(Placed, {
        providers: [provideWebCompat({ url: 'https://example.com/app/page' })],
        globalStyles: compileCss(SHEET, 'global', { generated: true } as object) as never,
      });
      await settle();
    } finally {
      console.warn = warn;
    }
    // Drawn in the middle, and tiled from the top left corner, as the platform's image is.
    const positions = said.filter((one) => /background-position/.test(one));
    assert.equal(positions.length, 1, said.join('\n'));
    assert.match(positions[0]!, /"left":"10%","top":0/);
    // One axis repeated and not the other is drawn repeated on neither, and said once per pair.
    assert.equal(imageIn('across')!.props['resizeMode'], 'center');
    assert.equal(imageIn('down')!.props['resizeMode'], 'center');
    assert.equal(imageIn('tiled')!.props['resizeMode'], 'repeat');
    assert.equal(said.filter((one) => /background-repeat/.test(one)).length, 2, said.join('\n'));
  });
});

describe('a background image on a drawing', () => {
  it('is drawn in the drawing, and not in a shape, which has no background', async () => {
    await render(Drawing, {
      providers: [provideWebCompat({ url: 'https://example.com/app/page' })],
      globalStyles: compileCss(SHEET, 'global', { generated: true } as object) as never,
    });
    await settle();
    assert.equal(imageIn('group'), undefined);
    assert.equal(imageIn('shape'), undefined);
    assert.ok(imageIn('drawing'));
  });
});

describe('a background image on an element that sets a background of its own', () => {
  it('is drawn only where the element sets none, or the rule is !important', async () => {
    const { instance: own } = await render(Own, {
      providers: [provideWebCompat({ url: 'https://example.com/app/page' })],
      globalStyles: compileCss(SHEET, 'global', { generated: true } as object) as never,
    });
    const script = (globalThis as { document?: any }).document.querySelector('[testID="script"]');
    const drawnIn = async (id: string) => {
      await settle();
      return imageIn(id) !== undefined;
    };
    const GRADIENT = 'linear-gradient(to top, red, blue)';
    for (const value of ['none', GRADIENT, 'var(--fade)']) {
      own.image.set(value);
      assert.equal(await drawnIn('image'), false, `background-image: ${value}`);
      assert.equal(await drawnIn('kept'), true, `${value} under !important`);
      own.image.set(null);
      assert.equal(await drawnIn('image'), true, `${value} taken away`);
    }
    for (const value of ['none', 'red', GRADIENT]) {
      own.whole.set(value);
      assert.equal(await drawnIn('whole'), false, `background: ${value}`);
      own.whole.set('');
      assert.equal(await drawnIn('whole'), true, `background: ${value} emptied`);
      for (const name of ['background', 'backgroundImage']) {
        script.style[name] = value;
        assert.equal(await drawnIn('script'), name === 'backgroundImage' && value === 'red', name);
        script.style[name] = '';
        assert.equal(await drawnIn('script'), true, `${name}: ${value} taken away`);
      }
    }
    script.style.backgroundSize = 'cover';
    assert.equal(await drawnIn('script'), true, 'a placement alone leaves the image');
  });
});

describe("a background image of a <gradient-text>'s", () => {
  it('is drawn in the fill the letters mask, and goes with the background', async () => {
    const app = await render(Lettered, {
      providers: [provideWebCompat({ url: 'https://example.com/app/page' })],
      globalStyles: compileCss(SHEET, 'global', { generated: true } as object) as never,
    });
    const drawnIn = () => {
      const [letters, fill] = screen.getByTestId('letters').children;
      assert.equal(letters!.viewName, 'Paragraph', 'the view is masked by its first child');
      return fill!.children.map((child) => child.viewName);
    };
    await settle();
    assert.deepEqual(drawnIn(), ['Image']);
    app.instance.on.set(false);
    await settle();
    assert.deepEqual(drawnIn(), []);
  });
});

describe('a background image repeated to fit its box', () => {
  it('says where it is repeated at its own size, with no space between', async () => {
    const said: string[] = [];
    const warn = console.warn;
    console.warn = (message: string) => void said.push(message);
    try {
      await render(Rounded, {
        providers: [provideWebCompat({ url: 'https://example.com/app/page' })],
        globalStyles: compileCss(SHEET, 'global', { generated: true } as object) as never,
      });
      await settle();
    } finally {
      console.warn = warn;
    }
    assert.equal(imageIn('rounded')!.props['resizeMode'], 'repeat');
    assert.equal(imageIn('spaced')!.props['resizeMode'], 'repeat');
    const repeats = said.filter((one) => /background-repeat/.test(one));
    assert.equal(repeats.length, 2, said.join('\n'));
  });
});

describe('a background image contained in its box', () => {
  it('says where it is repeated, as it is drawn once', async () => {
    const said: string[] = [];
    const warn = console.warn;
    console.warn = (message: string) => void said.push(message);
    try {
      await render(Contained, {
        providers: [provideWebCompat({ url: 'https://example.com/app/page' })],
        globalStyles: compileCss(SHEET, 'global', { generated: true } as object) as never,
      });
      await settle();
    } finally {
      console.warn = warn;
    }
    assert.equal(imageIn('repeated')!.props['resizeMode'], 'contain');
    assert.equal(imageIn('once')!.props['resizeMode'], 'contain');
    const repeats = said.filter((one) => /background-repeat/.test(one));
    assert.equal(repeats.length, 1, said.join('\n'));
    assert.match(repeats[0]!, /"x":"repeat","y":"no-repeat".*drawn once/);
  });
});

describe('a background image in a sheet of the app', () => {
  it('is refused, as native paints none', () => {
    const reports: string[] = [];
    compileCss('.wall { background: url(wall.jpg) }', 'app.css', {
      onUnsupported: (message: string) => reports.push(message),
    } as object);
    assert.match(reports[0] ?? '', /url\(\) is not something native can paint/);
  });

  it('is drawn in every box it comes to in one commit after the one it came in', async () => {
    const app = await render(Pair, {
      providers: [provideWebCompat({ url: 'https://example.com/app/page' })],
      globalStyles: compileCss(SHEET, 'global', { generated: true } as object) as never,
    });
    await settle();
    const document = (globalThis as { document?: any }).document;
    const engine = document.querySelector('[testID="first"]').engine;
    const before = engine.stats.commits;
    app.instance.on.set(true);
    await settle();
    await settle();
    assert.ok(imageIn('first') && imageIn('second'));
    // The commit that gave both boxes the image, and one that drew it in both.
    assert.equal(engine.stats.commits - before, 2);
  });
});
