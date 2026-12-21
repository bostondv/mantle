import { beforeAll, describe, expect, it } from 'vitest';
import type { Draft, DraftsResponse } from '@fd/shared';
import type { FetchedText, PageFetcher } from '../src/providers/types.ts';
import {
  captionTracks,
  peekSocial,
  pickCaptionTrack,
  playabilityStatus,
  transcriptText,
  youtubeDescription,
  youtubeId,
  youtubeTranscript,
  type TranscriptRead,
} from '../src/meals/social.ts';
import { MockPageFetcher } from '../src/providers/mock-misc.ts';
import { signedInRequest } from './helpers.ts';
import type { SignedIn } from './helpers.ts';
import captionFx from '../../../../fixtures/captions/index.json';

let as: SignedIn;
beforeAll(async () => {
  as = await signedInRequest('jamie');
});

/** A draft response: the Draft plus the `strategy` the import used. */
type Imported = Draft & { strategy: string; recipe_page: string | null };

const u = (s: string) => new URL(s);
const caption = (file: string) => captionFx.captions.find((c) => c.file === file)!.draft.title;
const TUSCAN = caption('instagram-tuscan-chicken.txt'); // the mock extractor's title for "Creamy Tuscan garlic chicken"
const POTATOES = caption('tiktok-smashed-potatoes.txt'); // ... and for "crispy smashed potatoes" (one amount in eight lines)
const LEMON_SPOKEN = caption('youtube-transcript-lemon-chicken.txt'); // ... and for the spoken "two tablespoons of honey"
const LEMON_TEXT = caption('youtube-description-lemon-chicken.txt'); // ... and for the description "Sheet pan lemon chicken"
const CHILI = 'Weeknight Turkey Chili'; // the recipe at https://www.example-recipes.test/chili (JSON-LD)
const PANCAKES = 'Fluffy Buttermilk Pancakes'; // the recipe at https://www.example-recipes.test/pancakes (JSON-LD)
const YT_DESC = 'https://youtube.com/shorts/Ab3dEf5GhIj?feature=share'; // description: potatoes with one amount; the transcript has the same
const YT_OG = 'https://youtu.be/OgOnly_4Vid'; // only og:description
const YT_TITLE = 'https://m.youtube.com/watch?v=TitleOnly01&t=3'; // only the oEmbed title
const YT_LINKED = 'https://youtu.be/PotatoLink1'; // description links a recipe page, a channel and linktr.ee
const YT_FULL = 'https://youtu.be/FullRecip01'; // description has a full recipe with amounts
const YT_NO_AMOUNTS = 'https://youtu.be/NoAmounts01'; // description names the ingredients without amounts; the transcript has them
const YT_NO_TRANSCRIPT = 'https://youtu.be/NoTranscr01'; // description without amounts, and no transcript
const YT_VLOG = 'https://youtu.be/VlogNoTx001'; // nothing to cook from, and no transcript
const TRANSCRIPT_VIDEO = 'https://youtu.be/Transcrpt01'; // the description has no recipe, the spoken transcript does
const IOS_VIDEO = 'https://youtu.be/IosOnly0001'; // the Android client is blocked: only the iOS client has a transcript
const NONE = 'https://youtu.be/Nothing0001'; // no page, no oEmbed, no transcript
const NO_TRANSCRIPT = 'android=player-404,ios=player-404';

describe('YouTube links', () => {
  it('normalises YouTube short links, shorts and m.youtube.com to the video id', () => {
    expect(youtubeId(u('https://youtu.be/Ab3dEf5GhIj'))).toBe('Ab3dEf5GhIj');
    expect(youtubeId(u('https://www.youtube.com/shorts/Ab3dEf5GhIj'))).toBe('Ab3dEf5GhIj');
    expect(youtubeId(u('https://m.youtube.com/shorts/Ab3dEf5GhIj?feature=share'))).toBe('Ab3dEf5GhIj');
    expect(youtubeId(u('https://m.youtube.com/watch?v=Ab3dEf5GhIj'))).toBe('Ab3dEf5GhIj');
    expect(youtubeId(u('https://www.youtube.com/watch'))).toBeNull();
  });

  it('decodes the escapes of a YouTube watch page description (newlines, unicode, quotes)', () => {
    const html = '<script>var ytInitialPlayerResponse = {"videoDetails":{"shortDescription":"Line one\\n\\n\\u2022 1\\u00bd tsp \\"salt\\"\\nCaf\\u00e9 \\ud83e\\uddc0"}};</script>';
    expect(youtubeDescription(html)).toBe('Line one\n\n• 1½ tsp "salt"\nCafé 🧀');
    expect(youtubeDescription('<script>var ytInitialPlayerResponse = {"videoDetails":{}};</script>')).toBeNull();
    expect(youtubeDescription('"shortDescription":"   "')).toBeNull();
  });

  it('takes the photo from the video thumbnail, and reads no caption when the caller skips it', async () => {
    expect(await peekSocial('YouTube', u(YT_DESC), new MockPageFetcher(), false)).toEqual({
      caption: null,
      image_url: 'https://i.ytimg.com/vi/Ab3dEf5GhIj/hqdefault.jpg',
      strategy: 'none',
      trace: 'caption=skipped',
    });
  });
});

describe('YouTube transcripts', () => {
  const text = (t: TranscriptRead) => (t.ok ? t.text : null);

  it('reads the English track a person wrote, not the auto-generated one, with entities decoded', async () => {
    const t = await youtubeTranscript('Transcrpt01', new MockPageFetcher());
    expect(t).toMatchObject({ ok: true, client: 'android' });
    expect(text(t)).toContain('Hey everyone, today we are making crispy smashed potatoes & they are so good.');
    expect(text(t)).toContain("don't be shy");
    expect(text(t)).not.toContain('smashed spuds');
  });

  it('reads both timedtext shapes: <text> segments, and <p> segments of <s> words', () => {
    expect(transcriptText('<transcript><text start="0">Salt &amp; pepper</text><text start="2">Stir.</text></transcript>')).toBe('Salt & pepper Stir.');
    expect(transcriptText('<timedtext><body><p t="0"><s>Crispy</s><s t="5"> smashed</s></p><p t="9">Roast.</p></body></timedtext>')).toBe('Crispy smashed Roast.');
    expect(transcriptText('<transcript></transcript>')).toBeNull();
  });

  it('picks an English track written by a person over auto-generated, and falls back to the first track', () => {
    const player = (tracks: object[]) => JSON.stringify({ playabilityStatus: { status: 'OK' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } } });
    const english = captionTracks(
      player([
        { baseUrl: 'https://www.youtube.com/a', languageCode: 'fr' },
        { baseUrl: 'https://www.youtube.com/b', languageCode: 'en', kind: 'asr' },
        { baseUrl: 'https://www.youtube.com/c', languageCode: 'en-GB' },
      ]),
    );
    expect(pickCaptionTrack(english)?.baseUrl).toBe('https://www.youtube.com/c');
    expect(pickCaptionTrack(captionTracks(player([{ baseUrl: 'https://www.youtube.com/a', languageCode: 'fr' }])))?.baseUrl).toBe('https://www.youtube.com/a');
    expect(captionTracks('{"playabilityStatus":{"status":"LOGIN_REQUIRED"}}')).toEqual([]);
    expect(captionTracks('not json')).toEqual([]);
    expect(playabilityStatus('{"playabilityStatus":{"status":"LOGIN_REQUIRED"}}')).toBe('LOGIN_REQUIRED');
    expect(playabilityStatus('not json')).toBe('unparsed');
  });

  it('falls back to the iOS client when the Android client is blocked', async () => {
    expect(await youtubeTranscript('IosOnly0001', new MockPageFetcher())).toEqual({
      ok: true,
      client: 'ios',
      text: 'Crispy smashed potatoes with olive oil & salt. Roast at 220 degrees for 25 minutes.',
    });
  });

  it('gives no transcript for a video that has none, and says what each client returned', async () => {
    expect(await youtubeTranscript('Nothing0001', new MockPageFetcher())).toEqual({ ok: false, trace: NO_TRANSCRIPT });
  });

  it('names a blocked client and a failed caption file in the trace', async () => {
    const track = { playabilityStatus: { status: 'OK' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl: 'https://www.youtube.com/api/timedtext?v=Fake0000001&lang=en', languageCode: 'en' }] } } };
    const json = (v: unknown): FetchedText => ({ url: '', status: 200, contentType: 'application/json', body: JSON.stringify(v) });
    const fake = {
      fetch: async (url: string) => ({ url, status: 404, html: '' }),
      fetchText: async (url: string) => ({ url, status: 500, contentType: 'text/xml', body: '' }),
      postJson: async (_url: string, body: unknown) => {
        const client = (body as { context: { client: { clientName: string } } }).context.client.clientName;
        return client === 'ANDROID' ? json({ playabilityStatus: { status: 'LOGIN_REQUIRED' } }) : json(track);
      },
    } as unknown as PageFetcher;
    expect(await youtubeTranscript('Fake0000001', fake)).toEqual({ ok: false, trace: 'android=LOGIN_REQUIRED,ios=timedtext-500' });
  });

  it('without a POST the transcript is not tried at all', async () => {
    const getOnly = { fetch: async (url: string) => ({ url, status: 404, html: '' }), fetchText: async (url: string) => ({ url, status: 404, contentType: '', body: '' }) } as unknown as PageFetcher;
    expect(await youtubeTranscript('Ab3dEf5GhIj', getOnly)).toEqual({ ok: false, trace: 'no-post' });
  });
});

describe('POST /api/import/url: YouTube videos', () => {
  it('reads a YouTube Short from the watch page shortDescription; a transcript with as many amounts keeps the description', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: YT_DESC }));
    expect(d.draft).toMatchObject({ title: POTATOES, source_url: YT_DESC, source_site: 'YouTube' });
    expect(d.strategy).toBe('youtube-watch>caption(8,q1)>transcript(ok,8,q1)>chose-caption');
  });

  it('falls back to og:description on a YouTube page without a description, and reads a transcript when the amounts are weak', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: YT_OG }));
    expect(d.draft).toMatchObject({ title: POTATOES, source_url: YT_OG, source_site: 'YouTube' });
    expect(d.strategy).toBe(`youtube-og>caption(8,q1)>transcript(fail:${NO_TRANSCRIPT})>chose-caption`);
  });

  it('falls back to the oEmbed title when the page has no description at all', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: YT_TITLE }));
    expect(d.draft).toMatchObject({ title: POTATOES, source_url: YT_TITLE, source_site: 'YouTube' });
    expect(d.strategy).toBe(`youtube-oembed>caption(8,q1)>transcript(fail:${NO_TRANSCRIPT})>chose-caption`);
  });

  it('imports the recipe page a YouTube description links to, skipping the channel and link-in-bio links', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: YT_LINKED }));
    expect(d.draft).toMatchObject({ title: PANCAKES, source_url: YT_LINKED, source_site: 'YouTube · example-recipes.test' });
    expect(d.strategy).toBe('youtube-watch>recipe-link');
    expect(d.recipe_page).toBe('https://www.example-recipes.test/pancakes');
  });

  it('a description with a full recipe is the draft: no transcript is tried', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: YT_FULL }));
    expect(d.draft).toMatchObject({ title: TUSCAN, source_url: YT_FULL, source_site: 'YouTube' });
    expect(d.strategy).toBe('youtube-watch>caption(12,q9)');
  });

  it('a description without amounts: the transcript, which has them, is chosen (youtube-watch>caption>transcript)', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: YT_NO_AMOUNTS }));
    expect(d.draft).toMatchObject({ title: LEMON_SPOKEN, source_url: YT_NO_AMOUNTS, source_site: 'YouTube' });
    expect(d.draft!.ingredients).toHaveLength(14);
    expect(d.strategy).toBe('youtube-watch>caption(9,q0)>transcript(ok,14,q11)>chose-transcript');
  });

  it('a description with no transcript to be had keeps the description draft', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: YT_NO_TRANSCRIPT }));
    expect(d.draft).toMatchObject({ title: LEMON_TEXT, source_url: YT_NO_TRANSCRIPT, source_site: 'YouTube' });
    expect(d.draft!.ingredients).toHaveLength(9);
    expect(d.strategy).toBe(`youtube-watch>caption(9,q0)>transcript(fail:${NO_TRANSCRIPT})>chose-caption`);
  });

  it('nothing to cook from and no transcript: caption_needed, and no draft is saved', async () => {
    const before = (await as.json<DraftsResponse>(await as.get('/api/drafts'))).drafts.length;
    const res = await as.post('/api/import/url', { url: YT_VLOG });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: 'caption_needed', source_url: YT_VLOG, source_site: 'YouTube' });
    expect((await as.json<DraftsResponse>(await as.get('/api/drafts'))).drafts.length).toBe(before);
  });

  it('a video with a spoken transcript and no description recipe: the transcript is read (youtube-watch>transcript)', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: TRANSCRIPT_VIDEO }));
    expect(d.draft).toMatchObject({ title: POTATOES, source_url: TRANSCRIPT_VIDEO, source_site: 'YouTube' });
    expect(d.strategy).toBe('youtube-watch>caption(0,q0)>transcript(ok,8,q1)>chose-transcript');
  });

  it('the Android client is blocked: the iOS transcript is read', async () => {
    const d = await as.json<Imported>(await as.post('/api/import/url', { url: IOS_VIDEO }));
    expect(d.draft).toMatchObject({ title: POTATOES, source_site: 'YouTube' });
    expect(d.strategy).toBe('youtube-oembed>caption(0,q0)>transcript(ok,8,q1)>chose-transcript');
  });

  it('asks for the caption when a YouTube video has nothing readable', async () => {
    expect(await as.json(await as.post('/api/import/url', { url: NONE }))).toMatchObject({ error: 'caption_needed', source_url: NONE, source_site: 'YouTube' });
  });

  it('a pasted caption skips the page fetch; the transcript is only tried when the pasted amounts are weak', async () => {
    const tuscan = 'Creamy Tuscan garlic chicken, the one that gets requested every week. 4 chicken breasts, 2 tbsp olive oil, 4 cloves garlic, 1 cup heavy cream, 1/2 cup chicken broth, 1/2 cup sun-dried tomatoes, 2 cups baby spinach.';
    const full = await as.json<Imported>(await as.post('/api/import/url', { url: NONE, text: tuscan }));
    expect(full.draft).toMatchObject({ title: TUSCAN, source_site: 'YouTube' });
    expect(full.strategy).toBe('pasted>caption(12,q9)');

    const potatoes = 'Crispy smashed potatoes with a long enough caption to use as the recipe text.';
    const weak = await as.json<Imported>(await as.post('/api/import/url', { url: NONE, text: potatoes }));
    expect(weak.draft).toMatchObject({ title: POTATOES, source_site: 'YouTube' });
    expect(weak.strategy).toBe(`pasted>caption(8,q1)>transcript(fail:${NO_TRANSCRIPT})>chose-caption`);
  });
});
