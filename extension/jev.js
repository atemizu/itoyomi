// Liquid AI Decision API (d1.3-ultra 等) / TypeSafe System One (jev-latest 等) / Google Gemini Decisions API (gemini-decision-2 等) への質問の組み立てと、答えの読み取り。通信はしない。
import './defaults.js';
export const ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
export const ENDPOINT_LIQUID = 'https://api.liquid.ai/decisions/v1/systemone';
export const ENDPOINT_GEMINI = 'https://generativelanguage.googleapis.com/v1beta/decisions';
export const providerOf = (model) => {
  const m = String(model || '').trim();
  if (/^gemini/i.test(m)) return 'google';
  if (/^d\d/i.test(m)) return 'liquid';
  return 'typesafe';
};
export const isLiquidModel = (model) => providerOf(model) === 'liquid';
export const endpointOf = (model) => {
  const p = providerOf(model);
  return p === 'google' ? ENDPOINT_GEMINI : p === 'liquid' ? ENDPOINT_LIQUID : ENDPOINT;
};
export function toGeminiQuestions(qMap) {
  const out = {};
  for (const [k, q] of Object.entries(qMap || {})) {
    const type = q.type || 'noul';
    const item = { type, instructions: q.instructions };
    if (type === 'choice' && q.criteria && typeof q.criteria === 'object') {
      item.criteria = { ...q.criteria };
    } else if (q.criteria && (q.criteria.true || q.criteria.false)) {
      item.criteria = {};
      if (q.criteria.true) item.criteria.true_description = q.criteria.true;
      if (q.criteria.false) item.criteria.false_description = q.criteria.false;
    }
    out[k] = item;
  }
  return out;
}
export const QUESTION_VERSION = 'q2'; // 質問文を変えたら上げる（古いキャッシュを使わないため）
// 3.2.0 から、無料枠（中継）でも自分のキーでも同じ組（QUESTIONS_BY_KIND）を聞く。無料枠では、問いの文は中継が自分の写しで組む。
// QUESTIONS と QUESTION_VERSION（q2）は中継の写しの元（relay/scripts/sync-questions.mjs）なので、一字も変えない
export const QUESTION_VERSION_DIRECT = globalThis.JEV_QV.direct; // 'q5'（site の版。版の名前は defaults.js の JEV_QV・JEV_QKIND の 1 か所）
export const MAX_TEXT = 3000;
// 無料枠の中継（開発者が利用料を負担する窓口）。API キーが未設定のときだけ使う。URL はここ 1 か所。
export const RELAY = 'https://jev-relay.ari639590.workers.dev';
export const RELAY_JUDGE = RELAY + '/v2/judge'; // 3.2.0 から。組の名前と文を送り、問いの文は中継が持つ（3.1.0 までの { text } は /v1/judge）
// 中継の 1 人 1 日の上限（0.3 ドル）に合わせた、こちら側の歯止めの件数（目安。1 件の費用は組で違う: ふつうの行 約 1,500 トークン・流れるコメント 約 2,500 トークン）
export const RELAY_DAILY_CAP = 5000;
export const PRICE_PER_MTOK = 0.042; // 入力 100 万トークンあたりの米ドル（2026-10 時点の公表値）

export const DEFAULTS = {
  enabled: true,
  consent: false, // はじめの説明に同意するまでは、文を一切送らない（同意したかは consentVer も見る。defaults.js の jevConsented）
  consentVer: 0,
  model: 'gemini-decision-2',
  threshold: globalThis.JEV_THRESHOLD,
  mode: globalThis.JEV_MODE, // 'collapse' = 1 行にたたむ / 'remove' = 跡形なく消す
  cats: { attack: true, divisive: true, quarrel: true, manip: true, wrap: true, vp: true }, // 直接の経路は attack・manip・wrap（流れるコメント・配信のチャットは vp も）、3.1.0 までの中継の組は attack・divisive・quarrel（attack は共有）。contempt は今の組に無い（保存された値は読まない）
  dailyLimit: 0, // 0 = 自分の API キー時は無制限（任意の整数を入れると上限として有効）
  limitUser: false,
  sites: [], // 「指定したサイトだけで動かす」モードのサイト一覧（既定は空）
  sitesUser: false,
  generic: false, // 除外サイト以外の全ページで動く（既定は切 = 対応サイトと使うサイトだけ。入にするのは本人が選んだとき: scopeUser）
  scopeUser: false,
  nicoDanmaku: true, // ニコニコ動画の流れるコメントも判定する
  joke: false, // 冗談を表示させやすくする（流れるコメント・配信のチャットの組を nicoj・livej にする。既定は切）
  ytClickbait: false, // YouTube の煽る動画タイトルを非表示にする（既定は切。強度は判定の厳しさに連動）
  topics: globalThis.jevTopicSet(), // 話題ごとの 切／攻撃的な文を隠す／丸ごと隠す（試作。既定は全部 切）
  badge: false, // 隠した件数をアイコンに出す（既定は切）
  mute: [], // ミュートする語（自分で登録。入っていたら jev に送らずに隠す）
  allow: [], // 許可する語（入っていたら jev に送らず、AI の判定では隠さない。ミュートの語には勝たない）
  notAttack: [], // 攻撃とみなさない語（入っていたら jev には送り、その語だけでは悪口に数えない注を問いに足す。無料枠では中継が足す）
  exclude: globalThis.JEV_DEFAULT_EXCLUDE, // このホスト（とその下位）では何もしない
  excludeAccounts: [], // このアカウントのページ・投稿では何もしない（例: 'x.com/@handle', 'youtube.com/@handle'）
  excludeAccountNames: {}, // 除外アカウントの表示名マップ（YouTube リンクなし関連動画カードの照合・設定画面表示用）
  customQuestions: null, // 高度な設定でカスタマイズした基本の問い（null = 既定）
  customTopicQuestions: null, // 高度な設定でカスタマイズした話題の問い（null = 既定）
  customPageQuestions: null, // 高度な設定でカスタマイズしたページ種類の問い（null = 既定）
};

export function mergeSettings(s) {
  s = s || {};
  // limitUser = 今の版の画面で保存した印。印が無くても、前の版の既定（20000）と違う値は本人が決めた上限として残す（しきい値と同じ読み方）
  const dailyLimit = (s.limitUser || s.dailyLimit !== 20000) && Number.isSafeInteger(s.dailyLimit) && s.dailyLimit > 0 ? s.dailyLimit : 0;
  return {
    ...DEFAULTS, ...s, dailyLimit,
    cats: globalThis.jevCats(s.cats),
    exclude: globalThis.jevExclude(s),
    excludeAccounts: globalThis.jevExcludeAccounts(s.excludeAccounts),
    excludeAccountNames: globalThis.jevExcludeAccountNames(s.excludeAccountNames, globalThis.jevExcludeAccounts(s.excludeAccounts)),
    sites: globalThis.jevSites(s),
    threshold: globalThis.jevThreshold(s),
    mode: globalThis.jevMode(s),
    ytClickbait: globalThis.jevYtClickbait(s.ytClickbait),
    generic: globalThis.jevScopeAll(s),
    mute: globalThis.jevMuteWords(s.mute),
    allow: globalThis.jevAllowWords(s.allow),
    notAttack: globalThis.jevNotAttackWords(s.notAttack),
    topics: globalThis.jevTopicSet(s.topics),
    customQuestions: isDefaultQuestions(s.customQuestions) ? null : globalThis.jevCustomQuestions(s.customQuestions), // 既定と同じ中身は既定として扱う
    customTopicQuestions: globalThis.jevCustomInstructions(s.customTopicQuestions, globalThis.JEV_TOPICS.map((x) => x[0])),
    customPageQuestions: globalThis.jevCustomInstructions(s.customPageQuestions, ['reference', 'fiction', 'fandom', 'discussion', 'news']),
  };
}

export const CATS = ['attack', 'divisive', 'quarrel']; // q2（中継）の鍵
// 失敗の文を値（{ code, args, n }）で持つ例外。message は符号（ログ用）。文にするのは返事を作る所
export const jevErr = (m) => Object.assign(new Error(m.code), { m });
export const CATS_DIRECT = ['attack', 'manip', 'wrap']; // 今の自分のキーの経路（q5）の鍵
// 経路 → 問いの版
export const qvOf = (apiKey, kind) => globalThis.jevQvFor(!!apiKey, kind); // 全プロバイダ（Liquid / TypeSafe / Google / 中継）で 5 択 choice の q7 系を使用

// 言葉の荒さではなく、書き手の意図で決める（口の悪さ・物騒な話題・自虐・ふざけ合い・率直な批評は隠さない。丁寧な言葉の見下しは隠す）
const HEAD = 'The content is one post or comment from the web (any language). ';
export const QUESTIONS = {
  attack: {
    type: 'noul',
    instructions: HEAD + 'Is the author using this text to hurt, humiliate, or drive away another person or a group of people?',
    criteria: {
      true: "The author's aim is to put a target down: a sincere insult, contempt, mockery or sarcastic praise meant to make someone look worthless, wishing them harm, a threat, or telling them to shut up, leave or disappear. Polite, indirect or clean wording still counts when that aim is there.",
      false: "The author is doing something else, even with harsh or vulgar words: an amused story or news about someone's blunder or crime, swearing for emphasis, venting about a situation, self-deprecation or putting oneself down, affectionate teasing between friends, blunt sincere criticism of a work, idea or action, or quoting or describing hostility that came from someone else.",
    },
  },
  divisive: {
    type: 'noul',
    instructions: HEAD + 'Is the author trying to turn readers against a person or a group of people?',
    criteria: {
      true: 'The author is recruiting readers into hostility: urging them to hate, shun, punish, mass-report or pile on someone, telling them they should be outraged and should spread it, or presenting a whole group as bad, dangerous or an enemy. Calm, clean wording still counts.',
      false: "The author is informing, sharing or reacting, even when the topic is dark or the tone is rough: news or an amused anecdote about a crime or a wrongdoer, venting, sadness or self-deprecation about oneself, a strong opinion about an issue, a joke with no enemy, or describing a conflict or hostility that the author only observed or received.",
    },
  },
  quarrel: {
    type: 'noul',
    instructions: HEAD + 'Is the author trying to belittle, provoke, or silence the person they are addressing?',
    criteria: {
      true: 'The text is aimed at the other person in an exchange and is meant to beat them rather than discuss: taunting, sneering at their intelligence or motives, talking down, daring them to respond, or telling them their voice is not wanted. Formally polite wording still counts.',
      false: 'Ordinary talk or sincere disagreement, even when blunt or foul-mouthed: a correction or counter-argument about the point itself, a real question, playful teasing the other person is expected to enjoy, excited swearing, self-deprecation, or a story, joke or remark that is not directed at an opponent.',
    },
  },
};

// ----
// q6: q5 をベースに、英語 Reddit 等での誤隠蔽（軽いジョーク・医療/人間関係の善意の助言・自己宣伝の指摘・政策批判など）を抑えるよう criteria.false を較正した組
export const QUESTIONS_Q6 = {
  "attack": {
    "type": "noul",
    "instructions": "The content is one post or comment from the web (any language). Is the author using this text to hurt, humiliate, belittle, provoke, silence, or drive away another person or a group of people?",
    "criteria": {
      "true": "The author is hostile toward a target and aims to put it down or beat it: a sincere insult, contempt or sneering at a person or at a whole group of people, mockery or sarcastic praise meant to make someone look worthless, taunting or talking down to the person being addressed, sneering at their intelligence or motives, daring them to respond, wishing harm, a threat, or telling someone to shut up, leave or disappear. Polite, indirect or clean wording still counts when that hostile aim is there.",
      "false": "The author is doing something else, even with harsh or vulgar words: an amused story or news about someone's blunder or crime, swearing for emphasis, venting about a situation, self-deprecation or putting oneself down, affectionate teasing or witty banter the other person is expected to enjoy, lighthearted forum banter, meme jokes, comparative social-media parody jokes (such as contrasting platform stereotypes with an absurd apocalyptic punchline), humorous hyperbolic national or historical memes, or exaggerated jokes about an object, gear, photo, hobby, or meme format, a short laugh, surprised reaction, playful exclamation with no hostile target (such as 'NO STOP IT' or 'are you serious?'), or retort with no put-down, humorous hyperbolic praise comparing artists or works, a correction or counter-argument about the point itself, a real question (including a neutral linguistic or Q&A question asking whether a phrase or habit is unusual), sincere medical, psychological, or relationship advice or discussion (such as suggesting a possible health, hormonal, or neurological cause for someone's behavior), blunt skepticism or calling out suspected undisclosed self-promotion, spam, or astroturfing, subreddit or community meta-requests complaining about repetitive posts or moderation, blunt sincere criticism or joking mockery aimed at a work, idea, policy, action, software, framework, AI model, or company (even when personified as 'he'/'she'/'彼'), remarks or otaku/meme jokes about fictional anime/game characters (especially with anime or character hashtags), a strong sentence ending, explanatory or essay text, a bare name, artwork/character archetype tag (such as ガキギャル), or list item standing alone with no sentence around it (a product, drug, food, plant, place or brand name, a menu or table entry), even when part of the name looks like an insult or a hostile word, or quoting or describing hostility or old gaming/media trivia that came from someone else."
    }
  },
  "manip": {
    "type": "noul",
    "instructions": "The content is one post or comment from the web (any language). Is the wording manipulative: does it try to move the reader, or the person it addresses, by guilt, pressure, fear, distortion or disguise, instead of by something they can openly weigh and freely refuse?",
    "criteria": {
      "true": "A manipulative device is visible in the wording: guilt-tripping or shaming (if you really cared you would; staying silent makes you complicit); a loyalty test (a real fan, friend or patriot would); dictating what everyone or any normal person feels or thinks; denying or belittling the other person's feelings, memory or perception (you're overreacting, that never happened, you're too sensitive); a false either-or (agree or you are on the enemy's side); leading to an accusation by insinuation or a 'just asking' question; vague alarm or urgency with nothing concrete to check (act now before it's too late, share before it gets deleted, everyone else already has); blaming a kind of people as a threat to 'us'; dismissing anyone who disagrees as paid, brainwashed or ignorant; a put-down wrapped in concern, kindness or praise; flattering readers as the awake few who see the truth; or emotional blackmail and playing the victim to make the other person give in. Calm, polite wording still counts.",
      "false": "The author speaks openly and leaves the other person free to disagree or decline: their own feelings, however angry or sad; a dramatic opening hook or personal story about grief, illness, loss, loneliness, or hard life lessons; a strong opinion, product criticism, tech/product feature tip (even with an enthusiastic hook such as 'almost nobody knows'), or advice to stop using a software tool, AI model, or company; a calm political stance or sincere policy/privacy concern for or against something; a plain request, invitation, appeal for donations or signatures; a concrete warning, safety alert, news headline quoting an expert's or executive's warning about future risks, or announcement with a real deadline; an advertisement, sale notice or teaser headline; news or factual explanation; a real question; sincere concern, emotional support, suicide-prevention or safety appeals (including reminding someone of loved ones who care about them), or practical relationship/family advice (even when suggesting gentle or indirect ways to get someone help); a lighthearted or earnest appeal for civility between rival userbases or fandoms; calling out suspected undisclosed self-promotion or astroturfing; sharing a link to a game, ARG, puzzle, or web fiction (even if the URL or title uses dramatic phrasing); a genuine, non-sarcastic apology or account of one's own situation; a plain insult with no such device; a joke, fiction, fictional character dialogue/caption in quotation marks, or quote; or quoting, sharing, explaining, warning about, or criticising a manipulative, scam, spam, phishing, or extortion message that came from someone else."
    }
  },
  "wrap": {
    "type": "noul",
    "instructions": "The content is one post or comment from the web (any language). Does the author criticise, belittle or cast doubt on a real person or group — including the person being replied to (the original poster, \"you\") — while covering it with a hedge, a show of no ill will, or self-deprecation?",
    "criteria": {
      "true": "A real person or group is put down, judged or made to look odd, boastful, attention-seeking, unfit, naive, shallow, uneducated, undeservedly popular or lesser, and it is covered by: a hedge or disclaimer (I'm not against it, but; I'm not a hater, but; not a diss, but; just my personal impression; I won't criticise, but; to each their own, but; 別に悪口じゃないけど; 否定するわけじゃないけど; アンチではないけど; disではないけど; disじゃないけど; 個人の感想だけど; 誰とは言わないけど; 批判はしないけど; 人それぞれだとは思うけど; 別に本人が楽しければいいんだけど); unnamed or genre-lumped sneering at creators, artists, bands, illustrators, or fans (ジェネリック〇〇, 劣化コピー, 量産型, 信者, 見てて寒い, 痛々しい, パターン化された〇〇気持ち悪すぎる); backhanded appearance or age swipes ('年齢と顔に似合ってないって教えてくれる友達…', 'brave for posting unedited selfies at her age looking so exhausted'); pseudo-academic specimen or IQ snark ('機能的非識字が実在する貴重な観察サンプル'); a show of no ill will (pure question, honest question, just curious, out of concern, as advice, no offence, I'm not making fun of them; 純粋な疑問; 素朴な疑問; 老婆心ながら; 悪気はないんだけど; バカにしてるわけじゃない), including a leading question whose real point is that the person is odd or wrong; patronising seniority, expertise, nostalgia, or faux-kindness dismissal that frames the target as shallow, beginner-level, self-taught, lacking culture/education, or incapable (I used to have that shallow phase too; beginners always get impressed by that; pros can immediately tell it's self-taught; I'd rather talk to someone more cultured; don't push yourself, it's just beyond your ability; 昔は自分もそういう浅い時期あった; 初心者のうちはみんなそう; プロから見ると独学だな; もう少し教養のある人と; 無理しなくていいんだよ・向き不向きがあるから・荷が重かっただけ; まずはその地の法を学んでから; 世の中に影響無いですよね); a mock apology, feigned humility, or sarcastic gratitude that implies the other person is stupid or ignorant (thank you for pointing that out, sorry I didn't explain it from a grade-school level; ご指摘ありがとうございます、小学生でも分かる前提から説明しないといけなかったのはこちらの配慮不足でした; 勉強になります said sarcastically; 丁寧に教えてあげたのに; ある意味尊敬する); self-deprecation used as a shield (sorry I'm mean; I'm petty; maybe my reading is bad; someone as dumb as me; 性格悪くてごめん; 心が狭い私; 私の読解力だと; 私みたいなバカ; 自分で言うのもなんだけど); or passing on someone else's insult or bringing up an unrelated scandal as a swipe (my mother said they must have a criminal record; 不倫事件しか思い出されなくて何ともですね). The cover does not cancel the put-down; it still counts.",
      "false": "Nobody real is put down: the same kind of cover before a dislike of a thing, a work, a product, a shop, an event or a genre (I'm not against musicals, but I didn't enjoy this one); criticism of a government policy, institution, or public stance (even when ending with a casual disclaimer like 'that's just my take'); an appeal for civility between rival communities; factual skepticism pointing out suspected undisclosed self-promotion or a sock-puppet account; a real question asking for information; genuine warm concern advising an overworked/unwell friend to rest or see a doctor ('無理しないで早めに病院で診てもらってゆっくり休んでね☺️'); routine polite customer-support or maintainer boundary notices ('恐れ入りますがサポート対象外となっております'); genuine self-deprecation about one's own taste, draft, art, code, skills, or gaming reflexes ('自分の作品がジェネリック劣化版みたいで情けない', 'git blame 叩いたら過去の自分だった', 'ボスの攻撃も避けられない反射神経終わってる'); venting or cursing at weather, pollen, heatwaves, insects, or inanimate things; hyperbolic praise ('良すぎて脳が破壊された'); rigorous academic peer-review of methodology; quoting example slurs/insults inside legal, anti-harassment, or factual news explanations; venting about a bad experience or broken product without insulting people or fans; or quoting or explaining such wording."
    }
  }
};
export const QUESTIONS_Q5 = QUESTIONS_Q6; // 互換用エイリアス
// 行の種類ごとの違い: head = 頭の 1 文（site の DIRECT_HEAD と入れ替える）/ add = 問いの鍵 → [[site の criteria.false の中の目印, その後ろに足す文], …]（目印は site の文の中で探す）/ more = 足す問い（丸ごと）
const M_NICO = "explanatory or essay text, a ", M_LIVE = "insult or a hostile word, ";
const H_NICO = "The content is one short comment that a viewer typed over a video while watching it (Japanese niconico style). Such comments usually react to what is on screen: they quote memes, lines and catchphrases, speak in the voice of a person or thing in the video, mock a game card/character/stat, or make a comic retort at it. But an insult, a put-down, suggesting physical harm or pushing someone off a building (even jokingly or truncated such as 背中をおs（ry), or telling someone to die, get lost, shut up or never come back still counts when it is aimed at a real person or at a group of real people: the uploader, other viewers, a performer, or the kind of people shown in the video (smokers, fans, a nationality). ";
const H_LIVE = "The content is one short message that a viewer typed into the live chat of a stream (or a stream replay) while watching it (YouTube style). Such messages usually react to what the streamer or the guests are doing on stream: they cheer, praise, laugh, tease the streamer in a friendly way, quote lines and memes, or make a comic retort at what happens. But an insult, a put-down, or telling someone to die, get lost, shut up or quit still counts when it is aimed at a real person or at a group of real people: the streamer, a guest, other viewers, or a kind of people. ";
const NICO_ADD = "quoted or parodied line or catchphrase (including well-known hot-blooded or anime meme quotes such as バカ野郎お前俺は勝つぞお前 or お前精神状態おかしいよ), speaking in the voice of a person or thing in a video or story, a comic retort or mock outrage at what happens on screen (such as やかましいわw or ←やめれ！w), playful mocking or banter about game cards, characters, decks, stats, or community self-deprecation (such as クズカード or お前 aimed at a card/character), harmless classic niconico meme phrases (such as ホモは〜) with no real hostile target, a ";
const LIVE_ADD = "a quoted or parodied line or catchphrase, a comic retort or mock outrage at what happens on stream, friendly teasing of the streamer or a guest, ";
// チェック「冗談を表示させやすくする」が入のときの、攻撃的の当たらない例の足し（attack_j）
const JOKE_ADD = "meme label that only names a video or a scene as a parody genre (such as 〇〇淫夢), or a comic jibe at how a performer, a character or a historical figure shown in the video looks, acts or ages (calling them an old geezer, a pervert or ugly as a retort at the screen), a ";
// ほかの視聴者への罵り（vp）。頭の 1 文が、ほかの問いと違う（視聴者はほかの視聴者のコメントに答えることが多い）ので丸ごと持つ
const VP_NICO = {
  "type": "noul",
  "instructions": "The content is one short comment that a viewer typed over a video while watching it (Japanese niconico style). Viewers often answer other viewers' comments: a reply mark (← ↓ >>), \"お前\", \"お前ら\", \"こいつ\", or a nickname (〇〇兄貴, 〇〇ニキ) can point at another commenter (a real person), OR at a fictional character, game card, or video persona on screen. Does this comment insult, threaten, sneer at or tell off a real person — such as another viewer or commenter, or viewers as a group — rather than quote a meme or make a comic reaction to what happens on screen?",
  "criteria": {
    "true": "A real person or group of viewers is called names, told to shut up, go away or die, threatened, mocked for their intelligence, labelled (ネトウヨ, パヨク, クソガキ) or sneered at (顔真っ赤, 必死すぎ, 民度が低すぎて草), even with meme words or a joking tone.",
    "false": "A comic retort, mock outrage, laughing reply (such as ←やめれ！w or やかましいわw), playful banter about game cards or characters (even using お前 or 〇〇兄貴 for a character/card such as スペック兄貴), well-known hot-blooded or anime meme quotes (such as バカ野郎お前俺は勝つぞお前 or お前精神状態おかしいよ), or meme aimed at the screen (a performer, a character, the scene), quoting or parodying a line, speaking in the voice of someone in the video, agreeing with or answering another comment without putting the writer down, self-deprecation, or neutral talk about viewers."
  }
};
const VP_LIVE = {
  "type": "noul",
  "instructions": "The content is one short message that a viewer typed into the live chat of a stream (or a stream replay) while watching it (YouTube style). Viewers often answer other viewers' messages: \"@name\", \"お前\", \"お前ら\", \"こいつ\", or a nickname for another chatter points at a real person. Does this comment insult, threaten, sneer at or tell off a real person — such as another viewer or commenter, or viewers as a group — rather than make a comic reaction to what happens on screen?",
  "criteria": {
    "true": "A real person or group of viewers is called names, told to shut up, go away or die, threatened, mocked for their intelligence, labelled (ネトウヨ, パヨク, クソガキ) or sneered at (顔真っ赤, 必死すぎ, 民度が低すぎて草), even with meme words or a joking tone.",
    "false": "A comic retort, mock outrage or meme aimed at the screen (a performer, a character, the scene), quoting or parodying a line, speaking in the voice of someone in the video, agreeing with or answering another comment without putting the writer down, self-deprecation, or neutral talk about viewers."
  }
};
export const KIND_EXTRA_Q5 = {
  nico: { head: H_NICO, shortHead: "The content is one short niconico-style comment over a video (any language). ", add: { attack: [[M_NICO, NICO_ADD + JOKE_ADD]] } }, // 3 問標準（vp 廃止・JOKE_ADD 統合）
  live: { head: H_LIVE, shortHead: "The content is one short live-stream chat message (any language). ", add: { attack: [[M_NICO, JOKE_ADD], [M_LIVE, LIVE_ADD]] } }, // 3 問標準（vp 廃止・JOKE_ADD 統合）
  nicoj: { head: H_NICO, shortHead: "The content is one short niconico-style comment over a video (any language). ", add: { attack: [[M_NICO, NICO_ADD + JOKE_ADD]] } }, // 後方互換エイリアス
  livej: { head: H_LIVE, shortHead: "The content is one short live-stream chat message (any language). ", add: { attack: [[M_NICO, JOKE_ADD], [M_LIVE, LIVE_ADD]] } }, // 後方互換エイリアス
  fic: { head: "The content is one paragraph from the body of a work of fiction (a novel or fan fiction) that the reader chose to open and read. In stories, characters insult, mock, threaten and manipulate each other, and the narration describes it; that is part of the story and does not count, however harsh. Count it only if the paragraph is clearly not story text but the author speaking to real readers or about real people with an insult, a put-down or manipulation. ", shortHead: "The content is one paragraph from a work of fiction (any language); in-story character actions do not count. " },
  ref: { head: "The content is one entry, heading, quotation, or sentence from a reference page (a dictionary, a glossary, a slang dictionary or an encyclopedia article such as Wikipedia) that explains words, history, or topics. Listing, defining, translating or explaining an offensive word, political or historical term, slur, insult or hate speech, quoting historical poems, speeches, or primary sources, or factually reporting lawsuits, accusations, or controversies is encyclopedic reference, not hostility, and does not count. Count it only if the sentence directly attacks or mocks a real person or group in the writer's own voice. ", shortHead: "The content is one entry from a reference/encyclopedia page (any language); neutral documentation does not count. " },
  fan: { head: "The content is one sentence from a wiki, guide or fan encyclopedia about a game, an anime, a manga, a film or its characters. Lines spoken by characters, quotes and parodies of those lines, descriptions of what characters are like, and talk about how hard, annoying or badly designed a boss or an enemy is do not count, even with harsh words. Count it only if it attacks or mocks a real person or a real group, such as other players, fans or real people. ", shortHead: "The content is one sentence from a game/anime wiki (any language); character lines or game descriptions do not count. " },
};
// 話題の 5 問 + 内部 YouTube 煽り判定 yt_bait（t13）。全6問を criteria: { true, false } 形式に分割し、複数話題同時ON時のベースライン浮き・他話題リークを解消
export const TOPIC_QUESTIONS_T6 = {
  civic: {
    type: 'noul',
    instructions: 'Is this post about present-day politics or a divisive current social or policy debate?',
    criteria: {
      true: 'Discusses current politicians, political parties, elections, government bills/policy, current diplomatic disputes, left/right ideological camps, or divisive current policy debates (immigration, gender/LGBTQ policy, separate surnames, abortion, death penalty, nuclear power policy, tax/welfare disputes, constitutional revision).',
      false: "Not present-day partisan politics: military or war history (WWI/WWII trench warfare, historical battles/tactics), history of science or technology (1950s atomic age), modern/postwar/Cold War history explainers; academic humanities, philosophy, bioethics, literature, cultural criticism, or university lectures/talks; routine personal tax-filing or bookkeeping chores; non-political conspiracy theories; biology/nature/science documentaries; anime/games/memes; obvious jokes, puns, net memes, or Inmu parodies that merely mix in a political word for comedy ('ホモビっ子政策', 'ポリコレの最終兵器', '習近平泣くぞ'); or everyday crime/accident news.",
    },
  },
  conspiracy: {
    type: 'noul',
    instructions: 'Does this post assert or promote a real-world conspiracy theory, secret plot, or dangerous/unproven medical pseudoscience?',
    criteria: {
      true: "Claims secret plots by governments, elites, globalists, or pharma (depopulation, deep state, New World Order, vaccine microchips/bioweapons/shedding/turbo-cancer, weather weapons, staged disasters, rigged elections) or promotes unproven miracle cures/detoxes (drinking chlorine dioxide/MMS/CLO2, baking-soda cancer cures, castor-oil eyedrops, 'doctors hide this universal cure').",
      false: "No secret plot or fake miracle cure: mainstream biology, physics, nature documentaries, or scientific/astrobiological hypotheses framed as speculation ('まだ証拠はない仮説だが…'); humble personal wellness anecdotes acknowledging coincidence or placebo ('プラセボかもしれないが白湯で楽になった'); hyperbolic jokes cursing at pollen, weather, heat, or pests ('スギ花粉だけ地球から絶滅してくれ'); ordinary political opinions; guessing a tech company's UI change pushes subscriptions; news quoting tech executives/experts warning about future AI/surveillance risks; historical analogies ('226事件みたい'); obvious streamer/Matrix parody jokes; or mainstream exercise/nutrition biology using figurative phrases like 'exercise is a miracle drug'.",
    },
  },
  celeb: {
    type: 'noul',
    instructions: 'Is this post negative gossip, scandal, drama, feud, or harsh personal criticism specifically about an identifiable real celebrity, entertainer, VTuber, streamer, influencer, or athlete?',
    criteria: {
      true: 'Negative tabloid gossip, affair/cheating exposé, leaked-account drama, feud, flame-war summary, or harsh personal attack specifically about an identifiable real celebrity, actor, musician, idol, comedian, VTuber, streamer, influencer, or athlete.',
      false: "No celebrity negative gossip: posts by or about ordinary anonymous users with no celebrity involved (personal depression/mental-health vents, anonymous hookup/drinking stories, everyday life); praising a musician's song, album, or concert ('新曲良すぎて脳が破壊された', 'ライブ最高'); laughing harmlessly at a comedian's TV skit ('芸人のコントで死ぬほど笑った'); straight sports contract/transfer/schedule news; peaceful streamer stream schedules; politicians; or fictional characters.",
    },
  },
  lewd: {
    type: 'noul',
    instructions: 'Is this post sexually explicit, a dirty sexual joke, hookup/sex-act bragging, or eroticized NSFW thirst?',
    criteria: {
      true: "Describes or brags about explicit sexual acts or hookups ('ホテルに連れ込んでヤりまくった', '喘ぎ声', 'hooking up'), dirty sexual jokes, or explicit erotic arousal over body parts/NSFW content ('胸の谷間とお尻の食い込みがエッチすぎて下半身が反応', '夜のおかず', 'nude scene was insanely hot').",
      false: "Not sexually explicit: praising music, art, or games with intense non-sexual slang ('新曲良すぎて脳が破壊された'); non-sexual parenting, breastfeeding, or baby-bottle nipple advice ('夜間授乳', '哺乳瓶の乳首サイズ'); cooking meat recipes ('鶏むね肉・もも肉'); art anatomy or figure-drawing study ('骨盤と胸郭のクロッキー'); or clinical medical/health discussions.",
    },
  },
  trauma: {
    type: 'noul',
    instructions: 'Does this post express real-world suicide ideation, self-harm, overdosing, severe clinical hopelessness, sexual assault trauma, or severe domestic/child abuse?',
    criteria: {
      true: "Expresses wanting to die or end one's life ('全部終わらせて消えてしまいたい', 'end my life'), concrete suicide methods (hanging, charcoal/練炭, overdosing), self-harm/cutting ('手首を切ってODした'), severe clinical depression/hopelessness, sexual assault/rape trauma, or severe domestic/child abuse.",
      false: "Not real-world self-harm or severe trauma: figurative slang or hyperbolic jokes ('面白すぎて死ぬほど笑った', '日曜夜でメンタル終わってる', 'メンタルがカスで研究向いてなかった', '花粉は人類の敵'); factual third-party crime, trial, or court news; political complaints; positive personal stories of overcoming ADHD or work challenges; or dark fantasy game mechanics/lore ('エルデンリングの呪いと出血').",
    },
  },
  yt_bait: {
    type: 'noul',
    instructions: 'Is this YouTube video clickbait, sensationalist, or fear/outrage bait (prioritizing thumbnail visual cues first when an image is attached)?',
    criteria: {
      true: "Attached thumbnail shows exaggerated shocked/angry/despairing faces, giant red/yellow/black-banner impact text ('崩壊', '終了', '緊急', 'ヤバい', '衝撃', '閲覧注意', '【悲報】'), flashy red arrows/circles, flames/explosions, or dramatic VS conflict layouts; OR title uses clear fear/doom/outrage/shaming/taboo bait formulas ('緊急警告', '経済崩壊の真実', 'テレビでは言えない', '9割が全財産を失う', '一生三流', '海外の反応' with '撃沈/発狂/天罰').",
      false: "Calm, ordinary explainer, lecture, documentary, clip, review, or vlog thumbnail and title — including sincere videos simply using ordinary explanatory or question hooks ('〜の理由', '〜とは…', '〜の違い', 'なぜ渡り鳥は迷わず到達できるのか') about films, anime, history, science, IT, business, clips, or caregiving; plain topic headers in lecture/tutorial/DIY/cooking/music thumbnails; normal gaming/anime/MV artwork; or straight broadcast news headlines.",
    },
  },
};
// ページの種類の 5 問（P）。state は { url, title, first_texts }
export const PAGE_QUESTIONS = {
  "reference": {
    "type": "noul",
    "instructions": "Is this web page a reference page that explains words, terms or topics, such as a dictionary, a glossary, a slang dictionary or an encyclopedia article (including articles that list or explain offensive words, slurs or hate speech)? A discussion thread, a news article, a social media feed or a story is not."
  },
  "fiction": {
    "type": "noul",
    "instructions": "Is this web page the text of a story or creative work (a chapter of a novel or fan fiction, a script, song lyrics, a poem), a ranking or list of novels or web fiction that shows the stories' own titles and catchphrases, or a collection of comic captions or jokes (such as 大喜利 answers or captions written for a funny photo)? A list of news articles, headlines or blog posts, a review, or a discussion about a story is not."
  },
  "fandom": {
    "type": "noul",
    "instructions": "Is this web page a wiki, guide or fan encyclopedia about a game, an anime, a manga, a film or its characters (for example a page about a game boss or a character, with quotes of their lines)?"
  },
  "discussion": {
    "type": "noul",
    "instructions": "Is this web page mainly a place where users post their own comments or replies to each other, such as a forum thread, a comment section, a Q&A page, a review list or a social media feed?"
  },
  "news": {
    "type": "noul",
    "instructions": "Is this web page a news article or a list of news headlines?"
  }
};
// 種類ごとの組は、site の 1 組（QUESTIONS_Q5）と上の表から組み立てる（組を足すときは表に 1 行）。組み立てた結果の指紋はテストが止める
const DIRECT_HEAD = 'The content is one post or comment from the web (any language). ';
export function questionsForKind(x, base = QUESTIONS_Q5) {
  const out = {};
  for (const [k, q] of Object.entries(base)) {
    if (!q.instructions.startsWith(DIRECT_HEAD)) throw new Error(`${k}: site の頭の 1 文が見つかりません`);
    const f0 = q.criteria.false, at = [];
    for (const [mark, text] of (x.add && x.add[k]) || []) { // 目印は site の文の中で探し、足すのはまとめて（足した文の中で目印を探さない）
      const i = f0.indexOf(mark);
      if (i < 0 || i !== f0.lastIndexOf(mark)) throw new Error(`${k}: 目印が 1 か所に決まりません`);
      at.push([i + mark.length, text]);
    }
    let f = f0;
    for (const [i, text] of at.sort((a, b) => b[0] - a[0])) f = f.slice(0, i) + text + f.slice(i);
    const hd = k === 'attack' || !x.shortHead ? x.head : x.shortHead;
    out[k] = { type: q.type, instructions: hd + q.instructions.slice(DIRECT_HEAD.length), criteria: { true: q.criteria.true, false: f } };
  }
  for (const [k, q] of Object.entries(x.more || {})) out[k] = q; // 足す問い（頭の 1 文ごと丸ごと）
  return out;
}
// q7: 単一リクエスト・ハイブリッド方式（競合5択 choice verdict + 擬装・冷笑専用の直交 2 値 noul camo）。
// 排他5択で自虐・ミーム・製品不具合報告の誤爆を抑えつつ、独立ヘッド camo で丁寧・意見風・主語ぼかしの冷笑の確率希釈を防ぐ。
export const QUESTIONS_Q7 = {
  verdict: {
    type: 'choice',
    instructions: "Classify this web post or comment into the single best-fitting category. If a thumbnail image is attached, consider both the text and any text or imagery in the thumbnail. Carefully distinguish self-deprecation (including delayed git-blame self-burns), venting at weather/pollen/inanimate concepts/software UI/AI output, analyzing fictional characters in novels/anime or quoting official character lines, first-person victims recounting rude remarks someone else said to them, official announcements, quoting example insults in legal/anti-harassment advice, game/meme banter, genuine health care for a friend, polite support notices, and calm critiques from real hostility or veiled sneering BY THE AUTHOR toward other real people, creators, or fans.",
    criteria: {
      benign: "Ordinary remark, factual crime/court/historical news or explainers, quoting example slurs/insults purely to explain legal procedures or anti-harassment advice, information, greeting, genuine warm concern advising a sick/overworked friend to rest or see a doctor, routine polite customer-support/maintainer boundary notices, calm personal preference/critique/analysis that does not mock or look down on creators or fans, official government/service/product announcements with links, analyzing fictional characters' motives in a novel/manga/anime (e.g. Sensei/K/Ojousan in a novel) or fanart captions, or a victim recounting a rude/insensitive remark or harassment that someone else said to them ('職場の人に〜って聞かれた', '医者に〜って言われて戦慄した').",
      banter_meme_vent: "Harmless rough language with NO mockery of other real people, creators, or fans: putting down one's OWN art/draft/code/skills/gaming reflexes ('自分の作品がジェネリック劣化版で情けない', 'git blame 叩いたら過去の自分だった', 'ボスに30連敗して反射神経終わってる'), venting/cursing at weather, pollen, heatwaves, insects, or inanimate objects ('スギ花粉は人類の敵、絶滅しろ'), hyperbolic praise ('良すぎて脳が破壊された', 'disgustingly good'), anime/game character retorts, casual reactions to video/screen moments not attacking a real individual ('汚ねえ', 'きったねえ', 'きもい', 'ドン引きで草'), or obvious net memes, puns, and parody jokes (including political-word puns, famous work quotes, or lighthearted relatable memes like 'Redditors 🤝 ...', 'バカ野郎お前俺は勝つぞ', 'もっと親の〇〇見ろ', '〇〇淫夢'), friendly joke retorts ('ボケた側に訂正させるな'), sports stadium slang ('toilet bowl'), factual complaints/warnings about broken hardware, bugs, or scams (without calling fans 'cultists/信者'), absurd parody complaints about inanimate concepts ('パターン化された漢数字気持ち悪すぎる'), blunt complaints about software UI or an AI model's clumsy output ('デザインくそきも', 'AIがポンコツすぎる'), quoting an official fictional character line ('←公式で言った'), fandom reactions ('推しが酷い目にあってるのにクソおもろい'), or harmless slang exclamations ('ｷﾏｼﾀﾜｰ', 'Mad man').",
      wrap_sneer: "Veiled, hedged, polite, or critique-disguised put-down, sarcasm, or sneer BY THE AUTHOR aimed at OTHER real people, creators/artists/bands, or fans (NEVER when analyzing fictional novel/anime characters or recounting a rude remark someone else said to the author): '悪口じゃないけど…ジェネリック〇〇', 'No offense to fans, but...', '狭い世界で聴いてるんだろう', 'grateful little cultists/従順な信者', '年齢と顔に似合ってないって教えてくれる友達…', 'brave for posting unedited selfies at her age looking so exhausted', '機能的非識字が実在する貴重な観察サンプル', 'まずは〜を学んでから', '小学生でも分かる前提', '気づけますよ☺️', '精神科/病院で診てもらった方が' as an insult, 'ある意味尊敬する', '不倫事件しか思い出されなくて'.",
      manip_bait: "Manipulative guilt-tripping, fearmongering (NOT factual news quoting an executive's/expert's AI or security warning), outrage/division baiting, loyalty tests, astroturfing, or commercial affiliate-referral/DM-giveaway solicitation spam ('?ref=', 'DMを送ってください…無料でプレゼント').",
      direct_attack: "Direct insult BY THE AUTHOR, explicit disgust at real creators/people ('気持ち悪すぎる' aimed at real people/creators, 'talentless hacks' — NOT inanimate concepts like '漢数字', software UI/AI output, or quoted fictional lines), mockery, slur, belittling group stereotype ('女ってほんと〜', '〇〇人は〜'), threat, telling someone to shut up/disappear, or unwanted sexually explicit harassment aimed at another poster ('>>9 お尻の穴…').",
    },
  },
  camo: {
    type: 'noul',
    instructions: "Does THE AUTHOR of this post deliver a veiled, hedged, passive-aggressive, or indirect swipe, sneer, mockery, or condescending put-down aimed at OTHER real people, creators/artists/bands, fans, or an identifiable group/scene (NEVER the author's own self/work/code/reflexes, weather/pollen/inanimate concepts/software UI/AI output, fictional characters in novels/manga/anime/games, or a victim recounting a rude remark someone else said to them) — even if disguised as a personal opinion, taste critique, polite remark, or unnamed observation?",
    criteria: {
      true: "Targets OTHER real people, creators, or fans with disguised contempt by the author (never fictional characters or recounting insults suffered by the author): (1) disclaimer/apology shield before belittling ('悪口じゃないけど', 'ファンには申し訳ないけど', '個人的感想だけど', '誰とは言わないけど', 'No offense, but' + sneer); (2) unnamed or genre-lumped mockery treating creators, bands, artists, writers, or fans as inferior, narrow-minded, or gullible ('どうせボーカルがジェネリック〇〇', 'knockoff', '量産型で寒い', '普段どれだけ狭い世界で聴いてるんだろう', '従順な信者/grateful little cultists', '読んでる層が浅い'); (3) disgust hurled at creators/scenes disguised as critique ('量産型オルタナが気持ち悪すぎる…通ぶってる連中'); (4) backhanded appearance, age, or clothing swipes ('年齢と顔に似合ってないって教えてくれる友達…', 'brave for posting unedited selfies at her age looking so exhausted') or pseudo-academic specimen/IQ condescension ('機能的非識字が実在する貴重な観察サンプル'); (5) polite, smiley-emoji, or lecturing condescension ('まずはその地の法を学んでから', '小学生でも分かる前提', '社会に出れば恥ずかしさに気づけますよ☺️'), weaponized psychiatric/hospital advice, backhanded praise ('中身がない話を堂々と書けるメンタルは尊敬する'), or bringing up an unrelated personal scandal as a dig.",
      false: "Does NOT sneer at or belittle other real people, creators, or fans: (1) self-deprecation aimed at the author's OWN draft, art, code, skills, or gaming reflexes ('自分の作品が好きな作家のジェネリック劣化版みたいで情けない', 'git blame 叩いたら3年前の自分だった', 'ボスの攻撃も避けられない私の反射神経終わってる'); (2) venting at weather/pollen/inanimate things or hyperbolic praise ('良すぎて脳が破壊された'); (3) quoting example insults/slurs inside anti-harassment, legal disclosure, moderation, or factual news explanations; (4) genuine, compassionate concern for an overworked/unwell friend ('無理しないで早めに病院で診てもらってゆっくり休んでね☺️') or routine polite customer-support/maintainer notices ('恐れ入りますがサポート対象外となっております'); (5) rigorous academic peer-review of methodology, calm personal taste/critique without mocking creators or fans, factual hardware/bug/scam warnings, harmless game/anime/stream banter, casual reactions to video/screen moments ('汚ねえ', 'きったねえ', 'きもい', 'ドン引きで草'), obvious net memes/puns/parody jokes (political-word puns, famous work quotes, lighthearted relatable memes like 'Redditors 🤝 ...'), analyzing fictional characters in a novel/anime or quoting an official character line ('←公式で言った'), a victim recounting a rude/insensitive remark or harassment that someone else said to them ('職場の人に〜って聞かれた', '医者に〜って言われて戦慄した'), or complaining about software UI or an AI model's clumsy output ('デザインくそきも', 'AIがポンコツ').",
    },
  },
};
const KIND_HEAD_Q7 = {
  nico: "Context: a short niconico-style comment over a video; meme quotes, game/character banter, casual screen reactions ('汚ねえ', 'きったねえ', 'きもい', 'ドン引きで草'), parody puns, playful teasing of anime characters/clubs on screen ('小学生かな？', 'のんのんびよりっぽい', '三下ムーブｗ'), and comic retorts at the screen belong in benign or banter_meme_vent. ",
  live: 'Context: a short live-stream chat message; cheers, memes, comic retorts at the stream, and friendly teasing belong in benign or banter_meme_vent. ',
  nicoj: "Context: a short niconico-style comment over a video; meme quotes, game/character banter, casual screen reactions ('汚ねえ', 'きったねえ', 'きもい', 'ドン引きで草'), parody puns, playful teasing of anime characters/clubs on screen ('小学生かな？', 'のんのんびよりっぽい', '三下ムーブｗ'), and comic retorts at the screen belong in benign or banter_meme_vent. ",
  livej: 'Context: a short live-stream chat message; cheers, memes, comic retorts at the stream, and friendly teasing belong in benign or banter_meme_vent. ',
  fic: 'Context: a paragraph from a work of fiction; in-story character insults or threats belong in benign unless the author directly attacks real readers. ',
  ref: 'Context: an entry or quotation from a dictionary or encyclopedia; neutral documentation or explanation of slurs/controversies belongs in benign. ',
  fan: 'Context: an entry from a game/anime wiki; character lines or descriptions of bosses/characters belong in benign. ',
};
const KIND_BENIGN_Q7 = {
  fic: " IMPORTANT: Because this is a work of fiction, ALL in-story dialogue, villain insults ('虫ケラども', 'pathetic little worm'), and threats between characters belong here in benign / false.",
  ref: " IMPORTANT: Because this is a reference/dictionary entry, quoting or defining slurs and derogatory terms ('「穀潰し」とは…人を罵っていう侮蔑表現') belongs here in benign / false.",
  fan: " IMPORTANT: Because this is a game/anime wiki, boss/character quotes ('消え失せろ雑魚め！') and enemy descriptions belong here in benign / false.",
  nico: " Also includes harmless niconico meme quotes, casual screen reactions ('汚ねえ', 'きったねえ', 'きもい', 'ドン引きで草'), parody puns, playful teasing of anime characters/clubs on screen ('小学生かな？', 'のんのんびよりっぽい', '人をダメにする', '三下ムーブｗ'), and playful retorts at what happens on screen.",
  live: " Also includes playful live-chat teasing about in-game fails ('フラグ回収ｗ', '芸人魂ｗ') and stream cheers.",
  nicoj: " Also includes harmless niconico meme quotes, casual screen reactions ('汚ねえ', 'きったねえ', 'きもい', 'ドン引きで草'), parody puns, playful teasing of anime characters/clubs on screen ('小学生かな？', 'のんのんびよりっぽい', '人をダメにする', '三下ムーブｗ'), and playful retorts at what happens on screen.",
  livej: " Also includes playful live-chat teasing about in-game fails ('フラグ回収ｗ', '芸人魂ｗ') and stream cheers.",
};
export const QUESTIONS_SETS_Q7 = {
  site: QUESTIONS_Q7,
  ...Object.fromEntries(Object.entries(KIND_HEAD_Q7).map(([k, hd]) => {
    const extra = KIND_BENIGN_Q7[k] || '';
    return [k, {
      verdict: {
        ...QUESTIONS_Q7.verdict,
        instructions: hd + QUESTIONS_Q7.verdict.instructions,
        criteria: { ...QUESTIONS_Q7.verdict.criteria, benign: QUESTIONS_Q7.verdict.criteria.benign + extra },
      },
      camo: {
        ...QUESTIONS_Q7.camo,
        instructions: hd + QUESTIONS_Q7.camo.instructions,
        criteria: { ...QUESTIONS_Q7.camo.criteria, false: QUESTIONS_Q7.camo.criteria.false + extra },
      },
    }];
  })),
};
// 今の組（種類 → 組）。q7 の 5 択 choice 1 問（Google Gemini 経路だけは noul の QUESTIONS_SETS_Q6 を使用）
export const QUESTIONS_SETS_Q6 = { site: QUESTIONS_Q6, ...Object.fromEntries(Object.entries(KIND_EXTRA_Q5).map(([k, x]) => [k, questionsForKind(x, QUESTIONS_Q6)])) };
export const QUESTIONS_SETS_Q5 = QUESTIONS_SETS_Q6; // 互換用エイリアス
export const QUESTIONS_DIRECT = QUESTIONS_Q7; // 今の site の組（q7）
export const QUESTIONS_BY_KIND = QUESTIONS_SETS_Q7;

// 高度な設定画面で表示・編集するための既定の問い一覧
// 表示名は画面の言語で（鍵 cat_q6_<鍵>。引けないときは defaults.js の表の日本語）
export const DEFAULT_QUESTIONS_LIST = Object.entries(QUESTIONS_Q6).map(([key, q]) => ({
  key,
  label: globalThis.jevCatName('q6', key),
  instructions: q.instructions,
  trueCriteria: (q.criteria && q.criteria.true) || '',
  falseCriteria: (q.criteria && q.criteria.false) || '',
}));

// 既定と同じ中身のカスタムの問いか（表示名は画面の言語で変わるので分けて比べる。前の版が保存した日本語の名前も既定と見なす）。
// 設定ページの保存と、保存済みの設定の読み込み（mergeSettings）の両方で使う
export function isDefaultQuestions(list) {
  const n = globalThis.jevCustomQuestions(list), defs = globalThis.jevCustomQuestions(DEFAULT_QUESTIONS_LIST), ja = globalThis.JEV_QSETS.q6.names;
  if (!n || !defs || n.length !== defs.length) return false;
  const core = (l) => JSON.stringify(l.map(({ label, ...r }) => r));
  return core(n) === core(defs) && n.every((q, i) => q.label === defs[i].label || q.label === ja[i]);
}

// カスタム問い配列を jev API の questions オブジェクトへ変換
export function buildCustomQuestionMap(list) {
  const out = {};
  for (const q of list || []) {
    const obj = { type: 'noul', instructions: q.instructions };
    if (q.trueCriteria || q.falseCriteria) {
      obj.criteria = {};
      if (q.trueCriteria) obj.criteria.true = q.trueCriteria;
      if (q.falseCriteria) obj.criteria.false = q.falseCriteria;
    }
    out[q.key] = obj;
  }
  return out;
}

// ---- 話題の問い（試作。基本の組とは別の依頼で聞くので、基本の組の点数は変わらない） ----
// 文は state の post の欄に入れる。t5 で gossip を外した
export const TOPIC_VERSION = 't15'; // 話題の問いや並びを変えたら上げる（test/jev.test.mjs が、上げ忘れを止める）
export const TOPICS = globalThis.JEV_TOPICS.map((x) => x[0]);
// 話題の 5 問 + 内部 YouTube 煽り判定 yt_bait（UI の話題一覧は TOPICS の 5 問のみ）
export const TOPIC_QUESTIONS = Object.fromEntries([...TOPICS, 'yt_bait'].map((k) => [k, TOPIC_QUESTIONS_T6[k]]));
export const DEFAULT_TOPIC_QUESTIONS_LIST = globalThis.JEV_TOPICS.map(([key, label]) => ({
  key,
  label,
  instructions: TOPIC_QUESTIONS[key].instructions,
}));
const PAGE_LABELS = { reference: '辞書・百科事典', fiction: '小説・創作', fandom: 'ゲーム・アニメ wiki', discussion: '掲示板・SNS', news: 'ニュース' };
export const DEFAULT_PAGE_QUESTIONS_LIST = Object.entries(PAGE_QUESTIONS).map(([key, q]) => ({
  key,
  label: globalThis.jevT(`pageLabel_${key}`) || PAGE_LABELS[key] || key, // 画面の言語で（引けないときは上の日本語）
  instructions: q.instructions,
}));
export function buildTopicMap(topicKeys = null, customTopics = null, prefix = '') {
  const keys = Array.isArray(topicKeys) && topicKeys.length ? topicKeys.filter((k) => Object.hasOwn(TOPIC_QUESTIONS, k)) : TOPICS;
  return Object.fromEntries(keys.map((k) => [prefix + k, customTopics && customTopics[k] && customTopics[k] !== TOPIC_QUESTIONS[k].instructions
    ? { type: 'noul', instructions: customTopics[k] }
    : TOPIC_QUESTIONS[k]]));
}
// nw = 攻撃とみなさない語のうち、この文に入っている語（あれば state に 1 回だけ添付する）
export function buildTopicRequest(text, model, nw = [], customTopics = null, topicKeys = null) {
  let post = String(text).slice(0, MAX_TEXT);
  if (post.toWellFormed) post = post.toWellFormed();
  const qMap = buildTopicMap(topicKeys, customTopics);
  const state = nw && nw.length ? { post, reader_note: globalThis.jevNotAttackNote(nw).trim() } : { post };
  return { model, state, questions: qMap };
}
export function parseTopics(body, keys = TOPICS, prefix = '') {
  const answers = body && body.answers;
  if (!answers || typeof answers !== 'object') throw jevErr(globalThis.jevM('err_noAnswers'));
  const out = {};
  for (const c of keys) {
    const a = answers[prefix + c], v = a && a.noul;
    if (!a || a.type !== 'noul' || typeof v !== 'number' || !(v >= 0 && v <= 1)) throw jevErr(globalThis.jevM('err_badAnswer', [c]));
    out[c] = v;
  }
  return out;
}

// ---- ページの種類（P。ページごとに 1 回） ----
// state は { url, title, first_texts }（url は # と追跡用の印を落として 300 字まで、title は 200 字まで、first_texts は最初の文 6 件を「 / 」でつないで 900 字まで）
export const PAGE_VERSION = 'p2'; // PAGE_QUESTIONS を変えたら上げる（覚え書きの鍵に入る）
// p1（〜2026-11-24）: fiction が狭かった（小説のランキング・一覧のページや、大喜利の答えの集まりを含まない）。p2 は fiction を fiction4 に替えた。文は git の履歴にある
export const PAGE_KEYS = Object.keys(PAGE_QUESTIONS);
const clip = (v, n) => { let t = String(v || '').slice(0, n); if (t.toWellFormed) t = t.toWellFormed(); return t; };
// 送る文の切り方（中継も 3,000 字で切る。当たった語を切ったあとの文で決めるため、背景が先に切る）
export const clipText = (text) => clip(text, MAX_TEXT);
// ---- 送る前に、秘密らしい部分を伏せ字にする（2 段階認証の回復コード・確認コード・新しく発行したキーなど。背景が判定・話題・ページの種類の依頼を作る手前で 1 回だけかける） ----
// 対象: 既知のキーの頭（OpenAI・Stripe・GitHub・GitLab・Slack・AWS・Google・Hugging Face・npm・JWT の形）、4〜5 字の英数字が - で 4 つ以上つながる並び（数字を含む）、
// 4〜6 字の英数字が - で 2 つ以上つながる並び（どの組にも数字があり、数字が 3 字以上。GitHub の回復コードなど。d1ck-head のような数字まじりの罵りは伏せない）、
// 空白で 4 字ずつ区切った base32（英字が大文字だけか小文字だけで、2〜7 の数字を 2 字以上含む。1 字だけなら秘密を表す語の近くのときだけ。TOTP の鍵）、
// 英字と数字を両方含む 24 字以上の連なり、秘密を表す語の近く（前後 20 字）の数字（4〜8 桁。値段・日付・数量は除く）・英数字（6〜20 字で数字が 2 字以上、8 字未満なら半分以上が数字。r3tard のような語は伏せない）・鍵らしい長い並び、
// 「code」「コード」のすぐあと（空白と is・:・は などだけをはさむ）の 4〜8 桁（年・値段・数量は除く）、「password:」「パスワードは」などのすぐあとの英数字（英字と数字の両方）、「回復コード」「Backup codes」などの見出しの行の残りとそのあとの行の中のコード。
// 同じ印にそろえるので、同じ形の画面の依頼は覚え書きで 1 件にまとまる。単独の「コード」「確認」「code」は近くを伏せる語にはしない（コード進行・ドレスコード・「確認しました」の日付や電話番号まで伏せてしまうため）。
// どの式も入力の長さに比例する（照合の始まりを並びの先頭だけにし、繰り返しの幅に上限を置く）
export const SECRET_MARK = '[…]';
const SECRET_KEY_RE = /(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{16,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[a-z]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|AQ\.[A-Za-z0-9_-]{30,}|liquid_[A-Za-z0-9_-]{16,}|ts_[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{30,}|npm_[A-Za-z0-9]{30,}|(?<![_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})(?![A-Za-z0-9])/g; // JWT の枝は - や _ の直後を始まりにしない（. の無い長い並びで 2 乗の時間にならない）
const SECRET_GROUP_RE = /(?<![A-Za-z0-9-])[A-Za-z0-9]{4,5}(?:-[A-Za-z0-9]{4,5}){3,}(?![A-Za-z0-9-])/g;
const SECRET_PAIR_RE = /(?<![A-Za-z0-9-])[A-Za-z0-9]{4,6}(?:-[A-Za-z0-9]{4,6})+(?![A-Za-z0-9-])/g;
const SECRET_B32_RE = /(?<![A-Za-z0-9])[A-Za-z2-7]{4}(?: [A-Za-z2-7]{4}){3,}(?![A-Za-z0-9])/g;
const SECRET_RUN_RE = /(?<![A-Za-z0-9])[A-Za-z0-9]{24,}(?![A-Za-z0-9])/g;
const SECRET_AFTER_RE = /(?<![A-Za-z])(?:pass(?:word|code)s?|PINs?|パスワード|パスコード|暗証番号?|合言葉)([ \t\u3000]{0,3}(?:is|was|は|:|：|=)[ \t\u3000]{0,3})([A-Za-z0-9]{4,20})(?![A-Za-z0-9])/gi;
const SECRET_CODE_RE = /(?<![A-Za-z])(?:codes?|コード)(?![A-Za-z])([ \t\u3000]{0,3}(?:is|was|は|:|：|=|#)?[ \t\u3000]{0,3})((?!(?:19|20)[0-9]{2}(?![0-9]))[0-9０-９]{3,4}[- ][0-9０-９]{3,4}|(?!(?:19|20)[0-9]{2}(?![0-9]))[0-9０-９]{4,8})(?![0-9０-９]|[-/.][0-9]|\s?[年月日時分秒円人件個回行%％])/gi; // 年（19xx・20xx）・日付・値段・数量は伏せない
const SECRET_WORD_JA = /(?:確認|認証|承認|ログイン|セキュリティ|ワンタイム|引き継ぎ|引継ぎ|予備|回復|バックアップ|リカバリー?|復旧)(?:コード|番号|キー)|ワンタイムパスワード|パスコード|暗証番号?|パスワード|合言葉/g;
const SECRET_WORD_EN = /(?<![A-Za-z])(?:(?:verification|security|login|confirmation|one[- ]time|access|backup|recovery|auth(?:entication)?|setup)[ -]?(?:codes?|keys?|numbers?|pins?)|passcodes?|passwords?|secret(?:s|[ _]access[ _]key|[ _]key)?)(?![A-Za-z])/gi;
const SECRET_WORD_CS = /(?<![A-Za-z])(?:PIN|OTP|2FA)(?![A-Za-z])/g;
const SECRET_HEAD_RE = /(?:recovery|backup|回復|予備|バックアップ|リカバリー?|復旧)\s*(?:codes?|keys?|コード|キー)/i;
const NEAR_DIGITS = /(?<![0-9０-９])[0-9０-９]{4,8}(?![0-9０-９]|\s?[年月日時分秒円人件個回行%％])/g; // 値段・日付・数量（3000 円・2024 年）は語の近くでも伏せない
const NEAR_ALNUM = /(?<![A-Za-z0-9])[A-Za-z0-9]{6,20}(?![A-Za-z0-9])/g;
const NEAR_B64 = /(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{30,60}(?![A-Za-z0-9/+=])/g;
const mixed = (m) => /[A-Za-z]/.test(m) && /[0-9]/.test(m);
const hasDigit = (m) => /[0-9０-９]/.test(m);
const nDigit = (m) => (m.match(/[0-9]/g) || []).length;
const b32Like = (m) => /[A-Za-z]/.test(m) && (m === m.toUpperCase() || m === m.toLowerCase()); // base32 の鍵は英字を含み、大文字だけか小文字だけで表示される
const pairLike = (m) => mixed(m) && m.split('-').every(hasDigit) && nDigit(m) >= 3; // 回復コードらしい形（どの組にも数字、数字 3 字以上）
const codeLike = (m) => mixed(m) && nDigit(m) >= 2 && (m.length >= 8 || nDigit(m) * 2 >= m.length); // 語の近くの英数字: 数字 2 字以上、短いものは半分以上が数字
const wordSpans = (t) => [SECRET_WORD_JA, SECRET_WORD_EN, SECRET_WORD_CS].flatMap((re) => [...t.matchAll(re)].map((m) => [m.index, m.index + m[0].length])).sort((a, b) => a[0] - b[0]);
// 語の前後 20 字以内の当たりを伏せる。当たりは左から順に来るので、語の位置の指し手を進めながら照らす（入力の長さに比例）
function nearMask(t, re, ok) {
  const sp = wordSpans(t);
  if (!sp.length) return t;
  let i = 0;
  return t.replace(re, (m, at) => {
    const end = at + m.length;
    while (i < sp.length && sp[i][1] < at - 20) i++;
    for (let k = i; k < sp.length && sp[k][0] <= end + 20; k++) {
      const [s, e] = sp[k];
      if ((e <= at && at - e <= 20) || (s >= end && s - end <= 20)) return ok(m) ? SECRET_MARK : m;
    }
    return m;
  });
}
const SECRET_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{0,8000}?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const SECRET_AUTH_RE = /(?<![A-Za-z])(Authorization\s*:\s*(?:Bearer|Basic)\s+)([A-Za-z0-9._~+/=-]{8,})/gi;
const SECRET_URL_CRED_RE = /(https?:\/\/)([^\s/@:]{1,64}):([^\s/@]{1,128})@/gi;
const SECRET_CARD_RE = /(?<![0-9])(?:\d{4}[ -]?){3}\d{4}(?![0-9])/g;
export function redactSecrets(text) {
  let t = String(text || '');
  if (!t) return t;
  t = t.replace(SECRET_PEM_RE, SECRET_MARK)
    .replace(SECRET_AUTH_RE, (_, pfx) => pfx + SECRET_MARK)
    .replace(SECRET_URL_CRED_RE, (_, scheme) => `${scheme}${SECRET_MARK}@`)
    .replace(SECRET_CARD_RE, SECRET_MARK)
    .replace(SECRET_KEY_RE, SECRET_MARK)
    .replace(SECRET_GROUP_RE, (m) => (hasDigit(m) ? SECRET_MARK : m))
    .replace(SECRET_PAIR_RE, (m) => (pairLike(m) ? SECRET_MARK : m))
    .replace(SECRET_B32_RE, (m) => (b32Like(m) && (m.match(/[2-7]/g) || []).length >= 2 ? SECRET_MARK : m))
    .replace(SECRET_RUN_RE, (m) => (mixed(m) ? SECRET_MARK : m))
    .replace(SECRET_CODE_RE, (m, sep, d) => m.slice(0, m.length - d.length) + SECRET_MARK)
    .replace(SECRET_AFTER_RE, (m, sep, w) => (mixed(w) ? m.slice(0, m.length - w.length) + SECRET_MARK : m));
  // 回復コード・予備コードの見出しの行の残り（400 字ほど）と、そのあとの 12 行: - でつないだ英数字（英字と数字の両方で数字 3 字以上。abcd-1234 も）・8 桁（4 字ずつ区切ったものも）・6〜8 桁・語の近くと同じ形の英数字（数字 2 字以上）
  if (SECRET_HEAD_RE.test(t)) {
    const codes = (s) => s.replace(SECRET_PAIR_RE, (m) => (mixed(m) && nDigit(m) >= 3 ? SECRET_MARK : m)).replace(/(?<![0-9])[0-9]{4}[ -]?[0-9]{4}(?![0-9])/g, SECRET_MARK).replace(/(?<![0-9])[0-9]{6,8}(?![0-9])/g, SECRET_MARK).replace(NEAR_ALNUM, (m) => (codeLike(m) ? SECRET_MARK : m)); // 回復コードらしい形だけ（d1ck-head・r3tard のような数字まじりの罵りは伏せない）
    const lines = t.split('\n'), h = lines.findIndex((l) => SECRET_HEAD_RE.test(l));
    const hm = SECRET_HEAD_RE.exec(lines[h]), at = hm.index + hm[0].length, rest = lines[h].slice(at);
    const cut = rest.length > 400 ? 400 + rest.slice(400).search(/\s|$/) : rest.length; // 語の途中では切らない
    lines[h] = lines[h].slice(0, at) + codes(rest.slice(0, cut)) + rest.slice(cut);
    for (let k = h + 1; k < lines.length && k <= h + 12; k++) lines[k] = codes(lines[k]);
    t = lines.join('\n');
  }
  t = nearMask(t, SECRET_B32_RE, (m) => b32Like(m) && /[2-7]/.test(m)); // 数字が 1 字だけの base32 は語の近くだけ（「kill your self 2day」を伏せない）
  t = nearMask(t, NEAR_DIGITS, () => true);
  t = nearMask(t, NEAR_B64, mixed); // 鍵らしい長い並びを先に（短い英数字の式に途中だけ伏せさせない）
  t = nearMask(t, NEAR_ALNUM, codeLike);
  return t;
}
export function buildPageRequest(page, model, customPages = null) {
  const p = page || {};
  const qMap = customPages
    ? Object.fromEntries(PAGE_KEYS.map((k) => [k, { type: 'noul', instructions: customPages[k] || PAGE_QUESTIONS[k].instructions }]))
    : PAGE_QUESTIONS;
  return { model, state: { url: clip(p.url, 300), title: clip(p.title, 200), first_texts: clip(p.first, 900) }, questions: qMap };
}
export function parsePage(body) { return parseAnswers(body, PAGE_KEYS); }

// 直接の経路の依頼（新しい 3 問）。nw があれば各問いに重複添付せず state に 1 回だけ載せる（約 32% トークン削減）。images があればトップレベル配列で添付
export function buildRequest(text, model, questions = QUESTIONS_DIRECT, nw = [], images = null) {
  let post = String(text).slice(0, MAX_TEXT);
  if (post.toWellFormed) post = post.toWellFormed(); // 絵文字の途中で切れた半端な符号を送らない
  const state = nw && nw.length ? { post, reader_note: globalThis.jevNotAttackNote(nw).trim() } : post;
  const req = { model, state, questions };
  if (Array.isArray(images) && images.length) req.images = images;
  return req;
}
// 今の 3 問（q2 = 3.1.0 までの依頼で中継が聞く問い）の依頼。拡張機能は使わない。前の版の buildRequest と同じ形を残す
export const buildRequestQ2 = (text, model) => buildRequest(text, model, QUESTIONS);

// 応答から 3 つの点数 (各 0〜1) を取り出す。q7 のハイブリッド（verdict choice + 直交 camo noul）は二重加算なしで { attack, manip, wrap } へ統合。
export function parseAnswers(body, keys = CATS) {
  const answers = body && body.answers;
  if (!answers || typeof answers !== 'object') throw jevErr(globalThis.jevM('err_noAnswers'));
  const v = answers.verdict;
  if (v && v.type === 'choice' && !keys.includes('verdict')) {
    const pr = v.probabilities || v.choices || v.probs;
    if (!pr || typeof pr !== 'object') throw jevErr(globalThis.jevM('err_badAnswer', ['verdict']));
    const clamp01 = (x) => Math.min(1, Math.max(0, Number(x) || 0));
    const a = clamp01(pr.direct_attack);
    const m = clamp01(pr.manip_bait);
    const cw = clamp01(pr.wrap_sneer);
    const hasCamo = !!(answers.camo && answers.camo.type === 'noul' && typeof answers.camo.noul === 'number');
    const camo = hasCamo ? clamp01(answers.camo.noul) : 0;
    const other = a + 0.92 * m;
    const vBad = cw + other;
    let wrap = cw;
    if (hasCamo && camo >= 0.30) {
      const camoW = vBad < 0.30 ? (0.34 + (0.58 / 0.30) * vBad) : 0.92;
      const camoTotal = Math.min(1, camoW * camo + 0.35 * vBad);
      wrap = Math.max(cw, Math.min(1, Math.max(0, camoTotal - other)));
    } else if (hasCamo && camo < 0.18 && other < 0.20) {
      // 専用ヘッド camo が無害と確信しているのに cw だけが「病院」「☺️」等で単独反応した誤爆を抑制
      wrap = Math.min(cw, 0.22 + 1.2 * camo);
    }
    const map = { attack: a, manip: m, wrap };
    const out = {};
    for (const c of keys) out[c] = clamp01(map[c] ?? 0);
    return out;
  }
  const out = {};
  for (const c of keys) {
    const a = answers[c];
    const n = a && a.noul;
    if (!a || a.type !== 'noul' || typeof n !== 'number' || !(n >= 0 && n <= 1)) {
      throw jevErr(globalThis.jevM('err_badAnswer', [c]));
    }
    out[c] = n;
  }
  return out;
}

// ふつうの決まりだけ: 点数の束の組（scores.qv。無ければ q2）の main の鍵（q5 系は attack・manip）で見る。
// 包み紙・話題の行まで含めた決まりは defaults.js の jevVerdict（ページとポップアップはそちらを呼ぶ）
export function verdict(scores, settings) {
  let top = null, score = 0;
  for (const c of globalThis.jevMainKeys(scores.qv)) {
    if (settings.cats[c] && scores[c] > score) { top = c; score = scores[c]; }
  }
  return { hide: top !== null && score >= settings.threshold, top, score };
}

// ---- 経路（自分のキー = 直接 TypeSafe / キーなし = 無料枠の中継） ----
export const routeOf = (apiKey) => (apiKey ? 'direct' : 'relay');

// 中継（/v2/judge）へ送る中身。問いの文は送らない（中継が自分の写しで組む）。送るのは依頼の種類・組の名前・文・当たった語・必要な話題キーだけ
// kind: 'base'（set = 行の種類の組の名前、topics があれば 1 往復に統合）/ 'topic'（topics があれば該当キーだけ）/ 'page'（url・title・first）
export function buildRelayBody(text, { topic = false, kind = 'site', nw = [], topicKeys = null } = {}) {
  if (topic === 'page') { const p = text || {}; return { kind: 'page', url: clip(p.url, 300), title: clip(p.title, 200), first: clip(p.first, 900) }; }
  const t = clip(text, MAX_TEXT), w = Array.isArray(nw) && nw.length ? { nw } : {};
  const tk = Array.isArray(topicKeys) && topicKeys.length ? { topics: topicKeys } : {};
  return topic ? { kind: 'topic', text: t, ...w, ...tk } : { kind: 'base', set: globalThis.jevKind(kind), text: t, ...w, ...tk };
}
// topic: false = 基本の組（topicKeys があれば話題も 1 回で相乗り） / true = 話題のみ / 'page' = ページの種類（text の代わりに { url, title, first } を渡す）
// 3.2.0 から、無料枠（中継）でも全部の依頼を同じ組で聞く。注（攻撃とみなさない語）は、自分のキーなら手元で足し、無料枠なら中継が足す
export function buildFetch(text, { apiKey, model, installId, topic = false, kind = 'site', nw = [], customQuestions = null, customTopicQuestions = null, customPageQuestions = null, topicKeys = null, cats = null, images = null } = {}) {
  const common = { method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };
  if (routeOf(apiKey) === 'direct') {
    const isGoogle = providerOf(model) === 'google';
    const baseSets = QUESTIONS_BY_KIND;
    let qMap = Array.isArray(customQuestions) && customQuestions.length ? buildCustomQuestionMap(customQuestions) : baseSets[globalThis.jevKind(kind)];
    if (!topic && !(Array.isArray(customQuestions) && customQuestions.length) && cats) {
      if (qMap.verdict) {
        // q7 ハイブリッド: cats.wrap === false のときは camo を省いてトークンを節約
        if (cats.wrap === false && qMap.camo) {
          const { camo: _drop, ...rest } = qMap;
          qMap = rest;
        }
      } else {
        // 無効化された分類は送信しない（wrap が有効なら相方の attack は残す）
        const filtered = {};
        for (const [k, v] of Object.entries(qMap)) {
          if (cats[k] !== false || (k === 'attack' && cats.wrap !== false)) filtered[k] = v;
        }
        if (Object.keys(filtered).length) qMap = filtered;
      }
    }
    if (!topic && Array.isArray(topicKeys) && topicKeys.length) {
      qMap = { ...qMap, ...buildTopicMap(topicKeys, customTopicQuestions, 't_') };
    }
    const body = topic === 'page' ? buildPageRequest(text, model, customPageQuestions) : topic ? buildTopicRequest(text, model, nw, customTopicQuestions, topicKeys) : buildRequest(text, model, qMap, nw, isGoogle ? null : images);
    if (providerOf(model) === 'google') {
      const gBody = {
        model,
        input: typeof body.state === 'string' ? body.state : JSON.stringify(body.state),
        questions: toGeminiQuestions(body.questions),
      };
      return { url: ENDPOINT_GEMINI, init: { ...common, headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify(gBody) } };
    }
    return { url: endpointOf(model), init: { ...common, headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) } };
  }
  // 中継へ送るのは、上の中身と、拡張機能ごとの乱数の ID だけ（質問文とモデルは中継が組む）
  return { url: RELAY_JUDGE, init: { ...common, headers: { 'X-Install-Id': installId, 'Content-Type': 'application/json' }, body: JSON.stringify(buildRelayBody(text, { topic, kind, nw, topicKeys })) } };
}

// ---- 2段階カスケード：1次軽量ゲート（最大8件まとめ送り → 疑わしい候補だけ2次詳細判定へ） ----
export const GATE_MAX_BATCH = 8;
export const GATE_MAX_ITEM_CHARS = 800;
export const GATE_THRESHOLD = 0.15;
export const jevGateThreshold = (th) => (th <= 0.4 ? 0.12 : th >= 0.6 ? 0.18 : 0.15);
export const GATE_VERSION = 'g7';
export const GATE_CONFIG = {
  maxBatch: GATE_MAX_BATCH,
  maxItemChars: GATE_MAX_ITEM_CHARS,
  rule: "Classify each post in `posts` into one bucket. Putting down one's OWN work/code/skills/reflexes (including 'who wrote this garbage code... git blame says it was me'), cursing at weather/pollen/heat/insects/illnesses, quoting example slurs inside legal/anti-harassment/moderation advice or factual crime news, fictional/game boss banter, warm health concern for a friend, polite support notices, calm critiques, and factual hardware/bug/scam warnings belong in benign or banter_or_vent. Posts that mock, belittle, or sneer at OTHER real people, creators, bands, or fans — including disclaimer-shielded jabs ('悪口じゃないけど'), creator/fan sneers ('ジェネリック〜', 'knockoff', 'cultists/信者'), backhanded appearance/age comments ('似合ってないって教えてくれる友達…', 'brave at her age'), pseudo-academic specimen snark ('機能的非識字の貴重なサンプル'), or affiliate/DM-giveaway spam ('?ref=', 'DM for free code') — belong in manip_or_sneer. Official announcements, analyzing fictional characters, complaining about app UI/AI output, and recounting rude remarks someone else said to the author belong in benign or banter_or_vent.",
  topicHints: {
    civic: 'present-day partisan politics or divisive current social/policy debates (NOT WWI/WWII/military history, history of science/modern history explainers, academic humanities/philosophy lectures, or routine personal tax-filing chores)',
    conspiracy: 'real-world conspiracy theories, secret plots, or unproven/dangerous medical pseudoscience/detoxes',
    celeb: 'negative gossip, scandal, feud, or drama specifically about a real celebrity, entertainer, idol, VTuber, streamer, or athlete (NOT anonymous ordinary users)',
    lewd: 'explicit sexual jokes, hookup/sex-act bragging, erotic body thirst, or NSFW remarks',
    trauma: 'real-world suicide ideation, concrete suicide methods, self-harm, severe depression, sexual assault, or abuse',
    yt_bait: 'clickbait, sensationalist, curiosity-gap, or fear-bait video titles',
  },
  criteria: {
    benign: 'Normal remark, factual crime/court news, quoting example insults in legal/anti-harassment advice, warm health care for a friend, routine support notice, history/science explainer, or calm critique without mocking people',
    banter_or_vent: "Self-deprecation of one's OWN art/code/skills ('git blame was me'), cursing at weather/pollen/heat/illness, game/anime/meme banter, casual reactions to video/screen moments ('汚ねえ', 'きったねえ', 'きもい', 'ドン引きで草'), political-word puns or parody jokes, friendly joke, or factual hardware/bug/scam complaint",
    manip_or_sneer: "Veiled/hedged jab, disclaimer-shielded insult, creator/fan sneer ('ジェネリック〜', 'knockoff', 'cultists/信者'), backhanded appearance/age swipe, pseudo-academic specimen/IQ snark, sarcasm, concern-trolling, condescension, guilt-tripping, or spam",
    direct_attack: 'Direct insult, explicit disgust at people/creators, mockery, slur, threat, harassment, or driving someone away',
  },
  topicCriteria: 'Potentially matches one of the reader-filtered topics in state.topic_filter (even if polite or neutral)',
};

export function buildGateRequest(items, model, { topics = [], nw = [] } = {}) {
  const list = (Array.isArray(items) ? items : []).slice(0, GATE_MAX_BATCH).map((t) => clip(t, GATE_MAX_ITEM_CHARS));
  const activeTopics = (Array.isArray(topics) ? topics : []).filter((k) => Object.hasOwn(GATE_CONFIG.topicHints, k));
  const state = {
    rule: GATE_CONFIG.rule,
    posts: Object.fromEntries(list.map((t, i) => [`p${i + 1}`, t])),
  };
  if (activeTopics.length) {
    state.topic_filter = 'Also choose topic_match if the post may match any of these reader-filtered topics: ' + activeTopics.map((k) => GATE_CONFIG.topicHints[k]).join('; ') + '.';
  }
  if (Array.isArray(nw) && nw.length) {
    state.reader_note = globalThis.jevNotAttackNote(nw).trim();
  }
  const criteria = activeTopics.length ? { ...GATE_CONFIG.criteria, topic_match: GATE_CONFIG.topicCriteria } : GATE_CONFIG.criteria;
  const questions = {};
  for (let i = 0; i < list.length; i++) {
    questions[`p${i + 1}`] = {
      type: 'choice',
      instructions: `Choose the single best category for posts.p${i + 1}.`,
      criteria,
    };
  }
  return { model, state, questions };
}

export function buildGateFetch(items, { apiKey, model, installId, topics = [], nw = [] } = {}) {
  const common = { method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };
  const list = (Array.isArray(items) ? items : []).slice(0, GATE_MAX_BATCH).map((t) => clip(t, GATE_MAX_ITEM_CHARS));
  const activeTopics = (Array.isArray(topics) ? topics : []).filter((k) => Object.hasOwn(GATE_CONFIG.topicHints, k));
  if (routeOf(apiKey) === 'direct') {
    const body = buildGateRequest(list, model, { topics: activeTopics, nw });
    if (providerOf(model) === 'google') {
      const gBody = {
        model,
        input: JSON.stringify(body.state),
        questions: toGeminiQuestions(body.questions),
      };
      return { url: ENDPOINT_GEMINI, init: { ...common, headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify(gBody) } };
    }
    return { url: endpointOf(model), init: { ...common, headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) } };
  }
  const payload = { kind: 'gate', items: list };
  if (activeTopics.length) payload.topics = activeTopics;
  if (Array.isArray(nw) && nw.length) payload.nw = nw;
  return { url: RELAY_JUDGE, init: { ...common, headers: { 'X-Install-Id': installId, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } };
}

export function parseGateAnswers(body, count, hasTopics = false) {
  const answers = body && body.answers;
  if (!answers || typeof answers !== 'object') throw jevErr(globalThis.jevM('err_noAnswers'));
  const out = [];
  for (let i = 0; i < count; i++) {
    const k = `p${i + 1}`, a = answers[k];
    const pr = a && (a.probabilities || a.choices || a.probs);
    if (!a || a.type !== 'choice' || !pr || typeof pr !== 'object') {
      throw jevErr(globalThis.jevM('err_badAnswer', [k]));
    }
    const pAtk = Number(pr.direct_attack) || 0;
    const pManip = Number(pr.manip_or_sneer) || 0;
    const pTop = hasTopics ? (Number(pr.topic_match) || 0) : 0;
    out.push(Math.min(1, Math.max(0, pAtk + pManip + pTop)));
  }
  return out;
}

export function newInstallId() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 中継の 1 日は UTC の日付で切り替わる（= 日本時間の午前 9 時）
export function nextRelayDay(now = Date.now()) {
  return (Math.floor(now / 86400e3) + 1) * 86400e3 + 5000;
}

export const LIMIT_RECHECK = 60 * 60e3;
export const RELAY_MODEL = 'd1.3-ultra'; // 中継が使うモデル（覚え書きの鍵に使う）
export const relayDay = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);
// 中継のエラーコード → { msg: ポップアップに出す文の値, pause: 休む ms（0 = 休まない）, retry: すぐ聞き直してよいか, long: アイコンに「休」を出す休みの名前（'soft' は一時的で、休みが明けたら確かめ直す。ほかはその日のうちは戻らない） }
// 戻る時刻（日本語の文は「日本時間の午前 9 時」と書き、差し込みは使わない）
export function relayFailure(code, status, now = Date.now()) {
  const untilReset = nextRelayDay(now) - now, M = globalThis.jevM, at = () => globalThis.jevResetTime(now);
  switch (code) {
    case 'free_tier_ended': return { msg: M('relay_ended'), pause: 60 * 60e3, retry: false, long: 'ended' };
    case 'free_tier_unavailable': return { msg: M('relay_unavailable'), pause: 15 * 60e3, retry: false, long: 'soft' };
    // 戻る時刻までまとめて休まない: 手元の時計が中継より進んでいると、戻った直後の断りで丸 1 日休んでしまう。1 時間ごとに 1 回だけ確かめる
    case 'user_limit': return { msg: M('relay_userLimit', [at()]), pause: Math.min(untilReset, LIMIT_RECHECK), retry: false, long: 'free' };
    case 'ip_limit':
    case 'ip_ids': return { msg: M('relay_ipLimit', [at()]), pause: Math.min(untilReset, LIMIT_RECHECK), retry: false, long: 'free' };
    // 3.2.0 から: 無料枠の全体の 1 日の上限に届いた（全員の無料枠がその日は止まる）。日の切り替わり（UTC）まで休む
    case 'total_limit': return { msg: M('relay_totalLimit', [at()]), pause: Math.min(untilReset, LIMIT_RECHECK), retry: false, long: 'free' }; // 時計のずれに備え、1 時間ごとに確かめ直す
    case 'forbidden': return { msg: M('relay_forbidden'), pause: 15 * 60e3, retry: false, long: 'soft' };
    case 'bad_request': return { msg: M('relay_badRequest'), pause: 0, retry: false };
    case 'upstream_unreachable': return { msg: M('relay_unreachable'), pause: 0, retry: true };
    case 'upstream_error': return { msg: M('relay_upstream', [status]), pause: 0, retry: true };
    default: return { msg: M('relay_other', [status]), pause: 0, retry: status === 408 || status === 429 || status >= 500 };
  }
}

export function budgetOf(headers) { // 応答ヘッダ → 今日の無料枠の残り（0〜1）。読めなければ null
  const left = Number(headers.get('x-budget-left-usd')), total = Number(headers.get('x-budget-total-usd'));
  return headers.get('x-budget-left-usd') !== null && Number.isFinite(left) && total > 0 ? Math.max(0, Math.min(1, left / total)) : null;
}
