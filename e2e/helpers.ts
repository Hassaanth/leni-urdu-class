import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------- The course as the content files describe it (never hard-code counts) ----------

export interface ContentUnit {
  id: string;
  title: string;
  host?: string;
  lessons: { id: string; title: string; kind?: string; phrases: { id: string; roman: string; emoji?: string }[] }[];
}

const CONTENT = join(process.cwd(), 'public', 'content');

/** Every unit file listed in course.json, in course order. */
export function courseUnits(): ContentUnit[] {
  const index = JSON.parse(readFileSync(join(CONTENT, 'course.json'), 'utf8')) as { units: { id: string; file: string }[] };
  return index.units.map((u) => JSON.parse(readFileSync(join(CONTENT, u.file), 'utf8')) as ContentUnit);
}

/** How many lessons the course has. */
export function lessonCount(): number {
  return courseUnits().reduce((n, u) => n + u.lessons.length, 0);
}

/** Reads the session's progress bar (0-100). */
export async function barValue(page: Page): Promise<number> {
  return Number(await page.locator('.session-top [role="progressbar"]').getAttribute('aria-valuenow'));
}

/** The exercise on screen (its plain data), read from the React props. */
export async function currentExercise(page: Page): Promise<{ kind: string; id: string; answer?: number; options?: unknown[]; pairs?: { phraseId: string }[] } | null> {
  return page.evaluate(() => {
    const body = document.querySelector('.session-body');
    const el = body?.querySelector('[data-kind]') ?? body?.querySelector(':scope > :not(.teacher):not(.test-head):not(.sx-pill)');
    if (!el) return null;
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    if (!key) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let f: any = (el as any)[key];
    while (f && !(f.memoizedProps?.ex && f.memoizedProps?.api)) f = f.return;
    return f ? JSON.parse(JSON.stringify(f.memoizedProps.ex)) : null;
  });
}

/**
 * Replaces the browser's speech recognition with a scripted fake, so speaking flows can be
 * tested without a microphone. Push results with `queueSpeech(page, ...)`.
 */
export async function installFakeRecognition(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__speechQueue = [];
    w.__speechStarts = 0;
    class FakeRecognition {
      lang = '';
      onstart: (() => void) | null = null;
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        (w.__speechStarts as number)++;
        w.__speechLang = this.lang;
        const next = (w.__speechQueue as { alts?: string[]; error?: string }[]).shift() ?? { alts: [] };
        setTimeout(() => {
          this.onstart?.();
          setTimeout(() => {
            if (next.error) {
              this.onerror?.({ error: next.error });
            } else {
              const alts = (next.alts ?? []).map((t) => ({ transcript: t, confidence: 0.8 }));
              if (alts.length) this.onresult?.({ resultIndex: 0, results: { length: 1, 0: Object.assign(alts, { isFinal: true }) } });
            }
            this.onend?.();
          }, 100);
        }, 20);
      }
      stop() {}
      abort() {
        this.onend?.();
      }
    }
    w.webkitSpeechRecognition = FakeRecognition;
    w.SpeechRecognition = FakeRecognition;
  });
}

export async function queueSpeech(page: Page, item: { alts?: string[]; error?: string }) {
  await page.evaluate((it) => (window as unknown as { __speechQueue: unknown[] }).__speechQueue.push(it), item);
}

export async function removeRecognitionAndRecorder(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.webkitSpeechRecognition;
    delete w.SpeechRecognition;
    delete w.MediaRecorder;
  });
}

/** Seeds settings so tests skip onboarding (and Leni's "which should I teach you to say?"). */
export async function seedSettings(page: Page, settings: Record<string, unknown> = {}) {
  await seedState(page, {}, settings);
}

/**
 * Seeds a saved state (version 1) plus settings, for flows that only open once something has
 * been taught: e.g. `placement: { date, level: 3 }` or review `cards`.
 */
export async function seedState(page: Page, state: Record<string, unknown>, settings: Record<string, unknown> = {}) {
  await page.addInitScript(
    ({ st, s }) => {
      if (!localStorage.getItem('bolo-urdu:v1')) {
        localStorage.setItem('bolo-urdu:v1', JSON.stringify({ version: 1, ...st, settings: { onboarded: true, genderAsked: true, soundEffects: false, ...s } }));
      }
    },
    { st: state, s: settings },
  );
}

/** A review card for a phrase the learner has met (for seeding). */
export function metCard(id: string, introducedOn: string) {
  return { id, introducedOn, box: 1, correct: 1, incorrect: 0, streak: 1, due: '2099-01-01', recent: ['c'] };
}

/**
 * Answers the current exercise correctly by reading its data from the React props (test-only
 * shortcut so we can drive a full lesson), using the DOM hooks of contract 7. Returns the
 * exercise kind, or null at the end.
 */
export async function answerCurrentExercise(page: Page): Promise<string | null> {
  return page.evaluate(async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const btns = () => [...document.querySelectorAll('button')] as HTMLButtonElement[];
    const usable = (b: Element | undefined | null): b is HTMLButtonElement =>
      !!b && !(b as HTMLButtonElement).disabled && b.getAttribute('aria-disabled') !== 'true';
    const click = (pred: (b: HTMLButtonElement) => boolean) => {
      const b = btns().find((x) => usable(x) && pred(x));
      b?.click();
      return !!b;
    };
    const byText = (t: string) => click((b) => b.textContent!.trim() === t);
    const body = document.querySelector('.session-body');
    // The exercise carries data-kind (contract 7a); the sx- pills and Leni's bubble are not it.
    const el = body?.querySelector('[data-kind]') ?? body?.querySelector(':scope > :not(.teacher):not(.test-head):not(.sx-pill)');
    if (!el) return null;
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'))!;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let f: any = (el as any)[key];
    while (f && !(f.memoizedProps?.ex && f.memoizedProps?.api)) f = f.return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ex: any = f?.memoizedProps.ex;
    if (!ex) return null;
    const w = window as unknown as { __speechQueue: unknown[] };
    /** Taps bank tiles in this order (contract 7c), falling back to the old tile row. */
    const tapTiles = async (words: string[]) => {
      for (const word of words) {
        const bank = [...document.querySelectorAll('.session-body .pl-bank button.pl-tile')] as HTMLButtonElement[];
        const pool = bank.length ? bank : ([...document.querySelectorAll('.session-body .row.wrap .tile')] as HTMLButtonElement[]);
        const t = pool.find((b) => usable(b) && (b.dataset.token ?? b.textContent!.trim()) === word);
        t?.click();
        await sleep(40);
      }
    };
    switch (ex.kind) {
      case 'mcq':
      case 'listen':
      case 'complete':
        (document.querySelectorAll('.session-body .options button.option')[ex.answer] as HTMLElement).click();
        await sleep(50);
        byText('Check');
        break;
      case 'fill':
        (document.querySelectorAll('.session-body .tile')[ex.answer] as HTMLElement).click();
        await sleep(50);
        byText('Check');
        break;
      case 'match': {
        const tiles = () => [...document.querySelectorAll('.session-body button.pl-match')] as HTMLButtonElement[];
        for (const p of ex.pairs) {
          if (tiles().length) {
            // contract 7d: English side, then the Urdu side of the same pair
            tiles().find((b) => b.dataset.side === 'en' && b.dataset.pair === p.phraseId)?.click();
            await sleep(40);
            tiles().find((b) => b.dataset.side === 'ur' && b.dataset.pair === p.phraseId)?.click();
          } else {
            click((b) => b.textContent!.trim() === p.en);
            await sleep(30);
            click((b) => b.textContent!.trim() === p.roman && b.classList.contains('roman'));
          }
          await sleep(40);
        }
        break;
      }
      case 'order':
      case 'listenTap':
        await tapTiles(ex.answer);
        byText('Check');
        break;
      case 'tapMeaning':
        await tapTiles(ex.answers[0]);
        byText('Check');
        break;
      case 'translate': {
        const ta = document.querySelector('.session-body textarea') as HTMLTextAreaElement;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, ex.accepted[0].replace('{name}', 'Sara'));
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(50);
        byText('Check');
        break;
      }
      case 'flashcard':
        byText('Flip card');
        await sleep(50);
        byText('I knew it');
        break;
      case 'repeat':
      case 'spokenQA': {
        const t = ex.kind === 'repeat' ? ex.phrase.urdu : ex.question.answers[0].urdu.replace('{name}', 'سارہ');
        w.__speechQueue?.push({ alts: [t] });
        (document.querySelector('.mic-btn') as HTMLElement)?.click();
        await sleep(400);
        break;
      }
      case 'say':
        byText("I've said it — show me");
        await sleep(150);
        byText('Got it');
        break;
      case 'dialogue':
        if (ex.mode === 'speak') {
          // Partner lines play by themselves; for each of the learner's lines: say it, then Continue.
          for (let i = 0; i < 40; i++) {
            if (document.querySelector('.session-body .result-card')) break;
            if (byText("I've said it — show me")) {
              await sleep(300);
              continue;
            }
            const lineContinue = [...document.querySelectorAll('.session-body button')].find(
              (b) => b.textContent!.trim() === 'Continue' && !(b as HTMLButtonElement).disabled,
            ) as HTMLButtonElement | undefined;
            if (lineContinue) {
              lineContinue.click();
              await sleep(300);
              continue;
            }
            await sleep(900);
          }
        }
        break;
      case 'readAloud':
        if (ex.passage.question) (document.querySelectorAll('.session-body .card.soft .options button')[ex.passage.question.answer] as HTMLElement).click();
        break;
    }
    await sleep(80);
    if (!byText('Continue')) byText('Skip speaking for now');
    return ex.kind as string;
  });
}
