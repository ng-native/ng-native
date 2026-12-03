/**
 * The platform's own dialogs and the share sheet.
 *
 * All of these are callback APIs, and the reason to wrap them is that a dialog is a *question*:
 * `Alert.alert` hands its answer to one of several `onPress` callbacks, so asking something and
 * acting on the answer means splitting one thought across three functions.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Dialogs, Sharing, type NativeDialogs } from '@ng-native/device';
import { dialogSource } from '../device/src/dialogs.ts';
import { serviceWith } from './injected.ts';

/** A platform that records what it was asked to show and lets a test answer. */
function ios(): NativeDialogs & {
  shown: unknown;
  tap(label: string): void;
  pick(index: number): void;
} {
  const state = {
    platform: 'ios',
    shown: null as unknown,
    buttons: [] as { text: string; style?: string; onPress?: () => void }[],
    select: null as ((index: number) => void) | null,
    alert(title: string, message: string | undefined, buttons: never) {
      state.shown = { title, message };
      state.buttons = buttons;
    },
    prompt(title: string, _m: string | undefined, onResult: (value: string | null) => void) {
      state.shown = { title };
      state.select = null;
      queueMicrotask(() => onResult('typed'));
    },
    actionSheet(
      options: { options: string[]; cancelButtonIndex: number },
      onSelect: (i: number) => void,
    ) {
      state.shown = options;
      state.select = onSelect;
    },
    tap: (label: string) => state.buttons.find((b) => b.text === label)?.onPress?.(),
    pick: (index: number) => state.select?.(index),
  };
  return state as never;
}

function android() {
  const platform = ios();
  return Object.assign(platform, {
    platform: 'android',
    prompt: undefined,
    actionSheet: undefined,
    toasts: [] as string[],
    toast(message: string) {
      (platform as unknown as { toasts: string[] }).toasts.push(message);
    },
  });
}

describe('a dialog', () => {
  it('resolves once it has been read', async () => {
    const native = ios();
    const dialogs = serviceWith(Dialogs.SOURCE, native, () => new Dialogs());
    const told = dialogs.tell('Saved');

    native.tap('OK');
    await told;
  });

  it('turns a confirmation into the answer, not three callbacks', async () => {
    const native = ios();
    const dialogs = serviceWith(Dialogs.SOURCE, native, () => new Dialogs());

    const answer = dialogs.confirm('Delete this?', { destructive: true });
    native.tap('OK');
    assert.equal(await answer, true);
  });

  it('resolves false when they back out', async () => {
    const native = ios();
    const dialogs = serviceWith(Dialogs.SOURCE, native, () => new Dialogs());

    const answer = dialogs.confirm('Delete this?');
    native.tap('Cancel');
    assert.equal(await answer, false);
  });

  it('paints a destructive confirmation the way the platform does', async () => {
    const native = ios();
    void serviceWith(Dialogs.SOURCE, native, () => new Dialogs()).confirm('Delete', {
      destructive: true,
    });
    const [cancel, confirm] = (native as unknown as { buttons: { style?: string }[] }).buttons;

    assert.equal(cancel!.style, 'cancel');
    assert.equal(confirm!.style, 'destructive');
  });

  it('leaves an ordinary confirmation ordinary', async () => {
    // The other half, and the half that was missing: every test above passed `destructive: true`,
    // so an implementation that painted every confirm button red would have passed all of them.
    // Red is how a platform says "this one cannot be undone", and it means nothing if it is on
    // everything.
    const native = ios();
    void serviceWith(Dialogs.SOURCE, native, () => new Dialogs()).confirm('Save this?');
    const [cancel, confirm] = (native as unknown as { buttons: { style?: string }[] }).buttons;

    assert.equal(cancel!.style, 'cancel', 'cancel is still cancel');
    assert.notEqual(confirm!.style, 'destructive');
  });
});

describe('asking for a line of text', () => {
  it('resolves what they typed', async () => {
    const dialogs = serviceWith(Dialogs.SOURCE, ios(), () => new Dialogs());
    assert.equal(await dialogs.ask('Name'), 'typed');
  });

  it('resolves null on a platform with no prompt, so a caller can fall back', async () => {
    // `Alert.prompt` is iOS only, and inventing one out of a modal and a text input would be a
    // dialog that looks nothing like the platform's.
    const dialogs = serviceWith(Dialogs.SOURCE, android() as never, () => new Dialogs());
    assert.equal(await dialogs.ask('Name'), null);
  });
});

describe('offering a choice', () => {
  it('is an action sheet on iOS, with cancel where the platform puts it', async () => {
    const native = ios();
    const dialogs = serviceWith(Dialogs.SOURCE, native, () => new Dialogs());

    const chosen = dialogs.choose('Photo', [{ label: 'Camera' }, { label: 'Library' }]);
    const shown = native.shown as { options: string[]; cancelButtonIndex: number };
    assert.deepEqual(shown.options, ['Camera', 'Library', 'Cancel'], 'a way out was added');
    assert.equal(shown.cancelButtonIndex, 2);

    native.pick(1);
    assert.equal(await chosen, 1);
  });

  it('marks a destructive choice for the action sheet to draw in red', async () => {
    const native = ios();
    void serviceWith(Dialogs.SOURCE, native, () => new Dialogs()).choose('Photo', [
      { label: 'Keep' },
      { label: 'Delete', style: 'destructive' },
    ]);
    assert.equal((native.shown as { destructiveButtonIndex?: number }).destructiveButtonIndex, 1);
  });

  it('reports a dismissal as no choice at all', async () => {
    const native = ios();
    const chosen = serviceWith(Dialogs.SOURCE, native, () => new Dialogs()).choose('Photo', [
      { label: 'Camera' },
    ]);
    native.pick(1);
    assert.equal(await chosen, null);
  });

  it('reports a cancel the caller supplied as no choice either, as Android does', async () => {
    // iOS answers with the cancel's index for its button and for a tap outside the sheet alike.
    const choices = [{ label: 'Camera' }, { label: 'Not now', style: 'cancel' }] as const;
    const native = ios();
    const dialogs = serviceWith(Dialogs.SOURCE, native, () => new Dialogs());

    const declined = dialogs.choose('Photo', choices);
    assert.deepEqual((native.shown as { options: string[] }).options, ['Camera', 'Not now']);
    native.pick(1);
    assert.equal(await declined, null);

    const chosen = dialogs.choose('Photo', choices);
    native.pick(0);
    assert.equal(await chosen, 0);
  });

  it('is a dialog on Android, because that is what Android means by this', async () => {
    const native = android();
    const dialogs = serviceWith(Dialogs.SOURCE, native as never, () => new Dialogs());

    const chosen = dialogs.choose('Photo', [{ label: 'Camera' }, { label: 'Library' }]);
    native.tap('Library');
    assert.equal(await chosen, 1);
  });

  it('gives Android a way out too, since its dialog is not cancelable', async () => {
    /*
     * React Native puts up Android's alert with `cancelable: false`, so a press outside does
     * nothing and so does the back button. Without a Cancel button among the choices there is
     * literally no way to decline - the user has to pick something. iOS has had one appended since
     * this was written; Android had not.
     */
    const native = android();
    const dialogs = serviceWith(Dialogs.SOURCE, native as never, () => new Dialogs());

    const chosen = dialogs.choose('Photo', [{ label: 'Camera' }, { label: 'Library' }]);
    const labels = (native as unknown as { buttons: { text: string }[] }).buttons.map(
      (b) => b.text,
    );
    assert.deepEqual(labels, ['Camera', 'Library', 'Cancel']);

    native.tap('Cancel');
    assert.equal(await chosen, null, 'declining is not a choice');
  });

  it('shows every choice on a Mac, as an alert with no limit to its buttons', async () => {
    const native = Object.assign(android(), { platform: 'macos', toast: undefined });
    const dialogs = serviceWith(Dialogs.SOURCE, native as never, () => new Dialogs());
    const errors: unknown[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      const five = ['One', 'Two', 'Three', 'Four', 'Five'].map((label) => ({ label }));
      void dialogs.choose('Count', five);
    } finally {
      console.error = error;
    }
    const labels = (native as unknown as { buttons: { text: string }[] }).buttons.map(
      (b) => b.text,
    );
    assert.deepEqual(labels, ['One', 'Two', 'Three', 'Four', 'Five', 'Cancel']);
    assert.deepEqual(errors, [], 'the three-button limit is Android');
  });

  it('does not add a second Cancel when the caller supplied one', async () => {
    const native = android();
    const dialogs = serviceWith(Dialogs.SOURCE, native as never, () => new Dialogs());

    dialogs.choose('Photo', [{ label: 'Camera' }, { label: 'Not now', style: 'cancel' }]);
    const labels = (native as unknown as { buttons: { text: string }[] }).buttons.map(
      (b) => b.text,
    );
    assert.deepEqual(labels, ['Camera', 'Not now']);
  });

  describe("a list longer than Android's three buttons", () => {
    /** Android, with React Native's list dialog: records what it was handed and lets a test answer. */
    function listing() {
      const native = android();
      const shown = {
        list: null as { title: string; items: string[]; cancel: string } | null,
        answer: null as ((index: number | null) => void) | null,
      };
      Object.assign(native, {
        list(
          title: string,
          items: string[],
          cancel: string,
          onResult: (index: number | null) => void,
        ) {
          shown.list = { title, items, cancel };
          shown.answer = onResult;
        },
      });
      const dialogs = serviceWith(Dialogs.SOURCE, native as never, () => new Dialogs());
      return { native, shown, dialogs };
    }
    const actions = [
      { label: 'Rename' },
      { label: 'Share' },
      { label: 'Delete', style: 'destructive' },
    ] as const;

    it('is a list dialog, with every choice and a Cancel', async () => {
      const { shown, dialogs } = listing();
      const errors: unknown[] = [];
      const error = console.error;
      console.error = (...args: unknown[]) => void errors.push(args);
      let chosen: Promise<number | null>;
      try {
        chosen = dialogs.choose('Item', actions);
      } finally {
        console.error = error;
      }
      assert.deepEqual(shown.list, {
        title: 'Item',
        items: ['Rename', 'Share', 'Delete'],
        cancel: 'Cancel',
      });
      assert.deepEqual(errors, [], 'nothing is dropped, so nothing to warn of');
      shown.answer!(2);
      assert.equal(await chosen!, 2);
    });

    it('resolves null when the list is dismissed', async () => {
      const { shown, dialogs } = listing();
      const chosen = dialogs.choose('Item', actions);
      shown.answer!(null);
      assert.equal(await chosen, null);
    });

    it("takes the caller's cancel out of the list, as its button, and answers in the caller's indices", async () => {
      const { shown, dialogs } = listing();
      const chosen = dialogs.choose('Item', [
        { label: 'Rename' },
        { label: 'Not now', style: 'cancel' },
        { label: 'Share' },
        { label: 'Delete', style: 'destructive' },
      ]);
      assert.deepEqual(shown.list?.items, ['Rename', 'Share', 'Delete']);
      assert.equal(shown.list?.cancel, 'Not now');
      shown.answer!(1);
      assert.equal(await chosen, 2, 'Share is the third choice given');
    });

    it('puts the message under the title, since a list dialog shows no message', () => {
      const { shown, dialogs } = listing();
      void dialogs.choose('Item', actions, { message: 'Pick one' });
      assert.equal(shown.list?.title, 'Item\nPick one');
    });

    it('stays a dialog of buttons while they fit', () => {
      const { native, shown, dialogs } = listing();
      void dialogs.choose('Photo', [{ label: 'Camera' }, { label: 'Library' }]);
      assert.equal(shown.list, null);
      const labels = (native as unknown as { buttons: { text: string }[] }).buttons.map(
        (b) => b.text,
      );
      assert.deepEqual(labels, ['Camera', 'Library', 'Cancel']);
    });

    it('still says what it drops where there is no list dialog', () => {
      const native = android();
      const dialogs = serviceWith(Dialogs.SOURCE, native as never, () => new Dialogs());
      const errors: unknown[] = [];
      const error = console.error;
      console.error = (...args: unknown[]) => void errors.push(args);
      try {
        void dialogs.choose('Item', actions);
      } finally {
        console.error = error;
      }
      assert.equal(errors.length, 1);
    });
  });

  describe('with a message under the title', () => {
    const message = 'This will permanently delete this appointment. This cannot be undone.';
    const remove = [{ label: 'Delete', style: 'destructive' }] as const;

    /** React Native's own modules, recording what each dialog was handed. */
    function reactNative(os: string) {
      const calls = { sheet: null as Record<string, unknown> | null, alert: [] as unknown[] };
      return {
        calls,
        Platform: { OS: os },
        Alert: { alert: (...args: unknown[]) => void (calls.alert = args) },
        ActionSheetIOS: {
          showActionSheetWithOptions: (options: Record<string, unknown>) =>
            void (calls.sheet = options),
        },
        ToastAndroid: { show: () => {}, SHORT: 0, LONG: 1 },
      };
    }

    it("hands it to iOS's action sheet, which shows it under the title", () => {
      const native = reactNative('ios');
      const dialogs = serviceWith(Dialogs.SOURCE, dialogSource(native), () => new Dialogs());

      void dialogs.choose('Delete Appointment?', remove, { message });
      assert.equal(native.calls.sheet?.['title'], 'Delete Appointment?');
      assert.equal(native.calls.sheet?.['message'], message);
    });

    it('leaves the action sheet without one when none is given', () => {
      const native = reactNative('ios');
      const dialogs = serviceWith(Dialogs.SOURCE, dialogSource(native), () => new Dialogs());

      void dialogs.choose('Delete Appointment?', remove);
      assert.equal(native.calls.sheet?.['title'], 'Delete Appointment?');
      assert.equal('message' in native.calls.sheet!, false);
    });

    it("is the Android dialog's message", () => {
      const native = reactNative('android');
      const dialogs = serviceWith(Dialogs.SOURCE, dialogSource(native), () => new Dialogs());

      void dialogs.choose('Delete Appointment?', remove, { message });
      assert.equal(native.calls.sheet, null, 'no action sheet on Android');
      assert.deepEqual(native.calls.alert.slice(0, 2), ['Delete Appointment?', message]);
    });
  });
});

describe('saying something small', () => {
  it('is a toast where there is one', () => {
    const native = android();
    serviceWith(Dialogs.SOURCE, native as never, () => new Dialogs()).notify('Copied');
    assert.deepEqual((native as unknown as { toasts: string[] }).toasts, ['Copied']);
  });

  it('does nothing on iOS rather than interrupting with a modal', () => {
    // iOS has never had a toast. An alert for something that did not warrant interrupting anyone
    // is worse than saying nothing; an app that must be seen uses `tell`.
    const native = ios();
    serviceWith(Dialogs.SOURCE, native, () => new Dialogs()).notify('Copied');
    assert.equal(native.shown, null);
  });
});

describe('the share sheet', () => {
  it('reports whether anything took the content', async () => {
    const shared = serviceWith(
      Sharing.SOURCE,
      { share: async () => ({ action: 'sharedAction' }) },
      () => new Sharing(),
    );
    assert.equal(await shared.share({ url: 'https://example.com' }), true);

    const dismissed = serviceWith(
      Sharing.SOURCE,
      { share: async () => ({ action: 'dismissedAction' }) },
      () => new Sharing(),
    );
    assert.equal(await dismissed.share({ url: 'https://example.com' }), false);
  });

  it('does not open a sheet with nothing in it', async () => {
    let opened = false;
    const sharing = serviceWith(
      Sharing.SOURCE,
      {
        share: async () => ((opened = true), { action: 'sharedAction' }),
      },
      () => new Sharing(),
    );

    assert.equal(await sharing.share({ title: 'Just a title' }), false);
    assert.equal(opened, false);
  });

  it('treats a failure as a dismissal, because at the call site they are the same', async () => {
    const sharing = serviceWith(
      Sharing.SOURCE,
      {
        share: async () => {
          throw new Error('no sheet');
        },
      },
      () => new Sharing(),
    );
    assert.equal(await sharing.share({ message: 'hello' }), false);
  });
});

/**
 * What `dialogSource` decides from React Native's own modules.
 *
 * The capability check used to be "is the module there", and on a device it is there on both
 * platforms: `react-native` exports `ActionSheetIOS` on Android with a null TurboModule under it,
 * and `Alert.prompt` on Android with a body that checks `Platform.OS` and returns. Neither absence
 * is visible from JavaScript, so the platform name is what decides.
 */
describe('reading the platform off React Native', () => {
  const modules = (os: string) => ({
    Platform: { OS: os },
    // Present on both platforms, whatever the platform actually does with them.
    Alert: { alert: () => {}, prompt: () => {} },
    ActionSheetIOS: { showActionSheetWithOptions: () => {} },
    ToastAndroid: { show: () => {}, SHORT: 0, LONG: 1 },
  });

  it('takes the iOS-only ones on iOS', () => {
    const source = dialogSource(modules('ios'))!;
    assert.equal(typeof source.prompt, 'function');
    assert.equal(typeof source.actionSheet, 'function');
    assert.equal(source.toast, undefined, 'no toast on iOS, whatever the module says');
  });

  it("takes iOS's prompt on a Mac, whose alert module is iOS's, and no action sheet", () => {
    const source = dialogSource(modules('macos'))!;
    assert.equal(typeof source.prompt, 'function');
    assert.equal(source.actionSheet, undefined, 'a Mac has no action sheet: choose is an alert');
    assert.equal(source.toast, undefined);
  });

  it('leaves the iOS-only ones behind on Android, module or no module', () => {
    const source = dialogSource(modules('android'))!;
    assert.equal(source.prompt, undefined, 'Alert.prompt is there and does nothing: a hang');
    assert.equal(source.actionSheet, undefined, 'ActionSheetIOS is there and throws');
    assert.equal(typeof source.toast, 'function');
  });

  it('is nothing at all off a device', () => {
    assert.equal(dialogSource(null), null);
  });

  describe("React Native's Android list dialog", () => {
    /** Android with `DialogManagerAndroid`, recording what `showAlert` was handed. */
    const withDialogManager = (os = 'android') => {
      const shown = {
        config: null as Record<string, unknown> | null,
        error: null as ((message: string) => void) | null,
        action: null as ((action: string, key?: number) => void) | null,
      };
      const manager = {
        showAlert: (
          config: Record<string, unknown>,
          onError: (message: string) => void,
          onAction: (action: string, key?: number) => void,
        ) => {
          shown.config = config;
          shown.error = onError;
          shown.action = onAction;
        },
      };
      const native = {
        ...modules(os),
        TurboModuleRegistry: {
          get: (name: string) => (name === 'DialogManagerAndroid' ? manager : null),
        },
      };
      return { source: dialogSource(native as never)!, shown };
    };

    it('shows the items, a Cancel button, and lets Back and a tap outside dismiss it', () => {
      const { source, shown } = withDialogManager();
      source.list!('Item', ['Rename', 'Share'], 'Cancel', () => {});
      assert.deepEqual(shown.config, {
        title: 'Item',
        items: ['Rename', 'Share'],
        buttonNegative: 'Cancel',
        cancelable: true,
      });
    });

    it('answers the item tapped, and null for Cancel, a dismissal or an error', () => {
      const answers: (number | null)[] = [];
      for (const answer of [
        (s: ReturnType<typeof withDialogManager>['shown']) => s.action!('buttonClicked', 1),
        (s: ReturnType<typeof withDialogManager>['shown']) => s.action!('buttonClicked', 0),
        (s: ReturnType<typeof withDialogManager>['shown']) => s.action!('buttonClicked', -2),
        (s: ReturnType<typeof withDialogManager>['shown']) => s.action!('dismissed'),
        (s: ReturnType<typeof withDialogManager>['shown']) => s.error!('no activity'),
      ]) {
        const { source, shown } = withDialogManager();
        source.list!('Item', ['Rename', 'Share'], 'Cancel', (index) => answers.push(index));
        answer(shown);
      }
      assert.deepEqual(answers, [1, 0, null, null, null]);
    });

    it('is Android only, and only with the module there', () => {
      assert.equal(withDialogManager('ios').source.list, undefined);
      assert.equal(dialogSource(modules('android'))!.list, undefined, 'no module, no list');
    });
  });

  describe("Alert.prompt's buttons", () => {
    type Button = { text?: string; onPress?: (value?: string) => void };
    /**
     * What React Native's `Alert.prompt` does with its third argument: a function is the callback
     * of button 0, and with no buttons the native alert shows OK as 0 and Cancel as 1.
     */
    const prompting = () => {
      const shown: { press?: (label: string, value?: string) => void } = {};
      const native = {
        ...modules('ios'),
        Alert: {
          alert: () => {},
          prompt: (_t: string, _m: unknown, answer: ((text: string) => void) | Button[]) => {
            const buttons: Button[] =
              typeof answer === 'function'
                ? [{ text: 'OK', onPress: answer as Button['onPress'] }, { text: 'Cancel' }]
                : answer;
            shown.press = (label, value) =>
              buttons.find((button) => button.text === label)?.onPress?.(value);
          },
        },
      };
      const dialogs = serviceWith(
        Dialogs.SOURCE,
        dialogSource(native as never),
        () => new Dialogs(),
      );
      return { dialogs, shown };
    };

    it('resolves what was typed on OK', async () => {
      const { dialogs, shown } = prompting();
      const asked = dialogs.ask('Name');
      shown.press!('OK', 'Ada');
      assert.equal(await asked, 'Ada');
    });

    it('resolves null on Cancel, rather than never', async () => {
      const { dialogs, shown } = prompting();
      const asked = dialogs.ask('Name');
      shown.press!('Cancel');
      const outcome = await Promise.race([
        asked,
        new Promise((resolve) => setTimeout(() => resolve('unresolved'), 20)),
      ]);
      assert.equal(outcome, null);
    });
  });
});

describe("the desktop host's dialogs", () => {
  it("prompt with React Native's iOS Alert.prompt on macOS and Linux, and not on Android", () => {
    const native = (os: string) => ({
      Platform: { OS: os },
      Alert: { alert: () => {}, prompt: () => {} },
      ActionSheetIOS: { showActionSheetWithOptions: () => {} },
      ToastAndroid: { show: () => {}, SHORT: 0, LONG: 1 },
    });
    for (const os of ['macos', 'linux']) {
      assert.equal(typeof dialogSource(native(os) as never)?.prompt, 'function', os);
    }
    assert.equal(dialogSource(native('android') as never)?.prompt, undefined);
  });
});
