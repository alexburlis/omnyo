const SLACK_EMOJI_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ["+1", "👍"],
  ["thumbsup", "👍"],
  ["-1", "👎"],
  ["thumbsdown", "👎"],
  ["white_check_mark", "✅"],
  ["check", "✅"],
  ["heavy_check_mark", "✔️"],
  ["ballot_box_with_check", "☑️"],
  ["x", "❌"],
  ["heavy_multiplication_x", "✖️"],
  ["negative_squared_cross_mark", "❎"],
  ["tada", "🎉"],
  ["party_popper", "🎉"],
  ["confetti_ball", "🎊"],
  ["partying_face", "🥳"],
  ["rocket", "🚀"],
  ["eyes", "👀"],
  ["eye", "👁️"],
  ["heart", "❤️"],
  ["red_heart", "❤️"],
  ["orange_heart", "🧡"],
  ["yellow_heart", "💛"],
  ["green_heart", "💚"],
  ["blue_heart", "💙"],
  ["purple_heart", "💜"],
  ["black_heart", "🖤"],
  ["white_heart", "🤍"],
  ["brown_heart", "🤎"],
  ["broken_heart", "💔"],
  ["sparkling_heart", "💖"],
  ["heartpulse", "💗"],
  ["two_hearts", "💕"],
  ["revolving_hearts", "💞"],
  ["heartbeat", "💓"],
  ["cupid", "💘"],
  ["joy", "😂"],
  ["rofl", "🤣"],
  ["sob", "😭"],
  ["cry", "😢"],
  ["smile", "😄"],
  ["smiley", "😃"],
  ["grinning", "😀"],
  ["grin", "😁"],
  ["sweat_smile", "😅"],
  ["laughing", "😆"],
  ["satisfied", "😆"],
  ["slightly_smiling_face", "🙂"],
  ["simple_smile", "🙂"],
  ["upside_down_face", "🙃"],
  ["wink", "😉"],
  ["blush", "😊"],
  ["innocent", "😇"],
  ["smiling_face_with_3_hearts", "🥰"],
  ["heart_eyes", "😍"],
  ["star-struck", "🤩"],
  ["star_struck", "🤩"],
  ["kissing_heart", "😘"],
  ["kissing", "😗"],
  ["yum", "😋"],
  ["stuck_out_tongue", "😛"],
  ["stuck_out_tongue_winking_eye", "😜"],
  ["zany_face", "🤪"],
  ["stuck_out_tongue_closed_eyes", "😝"],
  ["money_mouth_face", "🤑"],
  ["hugging_face", "🤗"],
  ["face_with_hand_over_mouth", "🤭"],
  ["shushing_face", "🤫"],
  ["thinking_face", "🤔"],
  ["thinking", "🤔"],
  ["zipper_mouth_face", "🤐"],
  ["face_with_raised_eyebrow", "🤨"],
  ["neutral_face", "😐"],
  ["expressionless", "😑"],
  ["no_mouth", "😶"],
  ["smirk", "😏"],
  ["unamused", "😒"],
  ["face_with_rolling_eyes", "🙄"],
  ["grimacing", "😬"],
  ["lying_face", "🤥"],
  ["relieved", "😌"],
  ["pensive", "😔"],
  ["sleepy", "😪"],
  ["drooling_face", "🤤"],
  ["sleeping", "😴"],
  ["mask", "😷"],
  ["face_with_thermometer", "🤒"],
  ["face_with_head_bandage", "🤕"],
  ["nauseated_face", "🤢"],
  ["face_vomiting", "🤮"],
  ["sneezing_face", "🤧"],
  ["hot_face", "🥵"],
  ["cold_face", "🥶"],
  ["woozy_face", "🥴"],
  ["dizzy_face", "😵"],
  ["exploding_head", "🤯"],
  ["cowboy_hat_face", "🤠"],
  ["sunglasses", "😎"],
  ["nerd_face", "🤓"],
  ["face_with_monocle", "🧐"],
  ["confused", "😕"],
  ["worried", "😟"],
  ["slightly_frowning_face", "🙁"],
  ["frowning_face", "☹️"],
  ["open_mouth", "😮"],
  ["hushed", "😯"],
  ["astonished", "😲"],
  ["flushed", "😳"],
  ["pleading_face", "🥺"],
  ["frowning", "😦"],
  ["anguished", "😧"],
  ["fearful", "😨"],
  ["cold_sweat", "😰"],
  ["disappointed_relieved", "😥"],
  ["sweat", "😓"],
  ["scream", "😱"],
  ["confounded", "😖"],
  ["persevere", "😣"],
  ["disappointed", "😞"],
  ["tired_face", "😫"],
  ["weary", "😩"],
  ["triumph", "😤"],
  ["rage", "😡"],
  ["angry", "😠"],
  ["face_with_symbols_on_mouth", "🤬"],
  ["smiling_imp", "😈"],
  ["imp", "👿"],
  ["skull", "💀"],
  ["skull_and_crossbones", "☠️"],
  ["hankey", "💩"],
  ["poop", "💩"],
  ["shit", "💩"],
  ["clown_face", "🤡"],
  ["ghost", "👻"],
  ["alien", "👽"],
  ["robot_face", "🤖"],
  ["wave", "👋"],
  ["raised_back_of_hand", "🤚"],
  ["hand", "✋"],
  ["raised_hand", "✋"],
  ["spock-hand", "🖖"],
  ["ok_hand", "👌"],
  ["pinching_hand", "🤏"],
  ["v", "✌️"],
  ["crossed_fingers", "🤞"],
  ["love_you_gesture", "🤟"],
  ["the_horns", "🤘"],
  ["call_me_hand", "🤙"],
  ["point_left", "👈"],
  ["point_right", "👉"],
  ["point_up_2", "👆"],
  ["middle_finger", "🖕"],
  ["point_down", "👇"],
  ["point_up", "☝️"],
  ["fist", "✊"],
  ["facepunch", "👊"],
  ["punch", "👊"],
  ["left-facing_fist", "🤛"],
  ["right-facing_fist", "🤜"],
  ["clap", "👏"],
  ["raised_hands", "🙌"],
  ["open_hands", "👐"],
  ["palms_up_together", "🤲"],
  ["handshake", "🤝"],
  ["pray", "🙏"],
  ["writing_hand", "✍️"],
  ["nail_care", "💅"],
  ["muscle", "💪"],
  ["brain", "🧠"],
  ["saluting_face", "🫡"],
  ["melting_face", "🫠"],
  ["face_holding_back_tears", "🥹"],
  ["face_with_peeking_eye", "🫣"],
  ["heart_hands", "🫶"],
  ["shrug", "🤷"],
  ["woman-shrugging", "🤷‍♀️"],
  ["man-shrugging", "🤷‍♂️"],
  ["person_shrugging", "🤷"],
  ["face_palm", "🤦"],
  ["facepalm", "🤦"],
  ["woman-facepalming", "🤦‍♀️"],
  ["man-facepalming", "🤦‍♂️"],
  ["man-bowing", "🙇‍♂️"],
  ["bow", "🙇"],
  ["woman-raising-hand", "🙋‍♀️"],
  ["raising_hand", "🙋"],
  ["dancer", "💃"],
  ["man_dancing", "🕺"],
  ["runner", "🏃"],
  ["running", "🏃"],
  ["fire", "🔥"],
  ["100", "💯"],
  ["sparkles", "✨"],
  ["star", "⭐"],
  ["star2", "🌟"],
  ["dizzy", "💫"],
  ["boom", "💥"],
  ["collision", "💥"],
  ["zap", "⚡"],
  ["sunny", "☀️"],
  ["cloud", "☁️"],
  ["umbrella", "☂️"],
  ["rainbow", "🌈"],
  ["snowflake", "❄️"],
  ["droplet", "💧"],
  ["ocean", "🌊"],
  ["bulb", "💡"],
  ["memo", "📝"],
  ["pencil", "📝"],
  ["pencil2", "✏️"],
  ["warning", "⚠️"],
  ["rotating_light", "🚨"],
  ["no_entry", "⛔"],
  ["no_entry_sign", "🚫"],
  ["stop_sign", "🛑"],
  ["bangbang", "‼️"],
  ["interrobang", "⁉️"],
  ["question", "❓"],
  ["grey_question", "❔"],
  ["exclamation", "❗"],
  ["heavy_exclamation_mark", "❗"],
  ["grey_exclamation", "❕"],
  ["heavy_plus_sign", "➕"],
  ["heavy_minus_sign", "➖"],
  ["recycle", "♻️"],
  ["bug", "🐛"],
  ["wrench", "🔧"],
  ["hammer", "🔨"],
  ["hammer_and_wrench", "🛠️"],
  ["nut_and_bolt", "🔩"],
  ["gear", "⚙️"],
  ["toolbox", "🧰"],
  ["magnet", "🧲"],
  ["lock", "🔒"],
  ["unlock", "🔓"],
  ["key", "🔑"],
  ["old_key", "🗝️"],
  ["shield", "🛡️"],
  ["mag", "🔍"],
  ["mag_right", "🔎"],
  ["link", "🔗"],
  ["paperclip", "📎"],
  ["pushpin", "📌"],
  ["round_pushpin", "📍"],
  ["bookmark", "🔖"],
  ["bookmark_tabs", "📑"],
  ["label", "🏷️"],
  ["calendar", "📅"],
  ["date", "📅"],
  ["clock", "🕒"],
  ["stopwatch", "⏱️"],
  ["timer_clock", "⏲️"],
  ["alarm_clock", "⏰"],
  ["hourglass", "⏳"],
  ["hourglass_flowing_sand", "⏳"],
  ["watch", "⌚"],
  ["trophy", "🏆"],
  ["medal", "🏅"],
  ["first_place_medal", "🥇"],
  ["second_place_medal", "🥈"],
  ["third_place_medal", "🥉"],
  ["crown", "👑"],
  ["gem", "💎"],
  ["gift", "🎁"],
  ["balloon", "🎈"],
  ["ship", "🚢"],
  ["airplane", "✈️"],
  ["car", "🚗"],
  ["train", "🚆"],
  ["coffee", "☕"],
  ["tea", "🍵"],
  ["beer", "🍺"],
  ["beers", "🍻"],
  ["wine_glass", "🍷"],
  ["champagne", "🍾"],
  ["clinking_glasses", "🥂"],
  ["cake", "🍰"],
  ["birthday", "🎂"],
  ["pizza", "🍕"],
  ["taco", "🌮"],
  ["hamburger", "🍔"],
  ["apple", "🍎"],
  ["lemon", "🍋"],
  ["peach", "🍑"],
  ["avocado", "🥑"],
  ["cookie", "🍪"],
  ["doughnut", "🍩"],
  ["popcorn", "🍿"],
  ["speech_balloon", "💬"],
  ["thought_balloon", "💭"],
  ["bell", "🔔"],
  ["no_bell", "🔕"],
  ["mega", "📣"],
  ["loudspeaker", "📢"],
  ["mute", "🔇"],
  ["speaker", "🔈"],
  ["sound", "🔉"],
  ["loud_sound", "🔊"],
  ["chart_with_upwards_trend", "📈"],
  ["chart_with_downwards_trend", "📉"],
  ["bar_chart", "📊"],
  ["clipboard", "📋"],
  ["file_folder", "📁"],
  ["open_file_folder", "📂"],
  ["page_facing_up", "📄"],
  ["page_with_curl", "📃"],
  ["books", "📚"],
  ["book", "📖"],
  ["notebook", "📓"],
  ["package", "📦"],
  ["mailbox", "📫"],
  ["email", "📧"],
  ["envelope", "✉️"],
  ["inbox_tray", "📥"],
  ["outbox_tray", "📤"],
  ["computer", "💻"],
  ["desktop_computer", "🖥️"],
  ["keyboard", "⌨️"],
  ["iphone", "📱"],
  ["telephone_receiver", "📞"],
  ["camera", "📷"],
  ["video_camera", "📹"],
  ["movie_camera", "🎥"],
  ["tv", "📺"],
  ["headphones", "🎧"],
  ["microphone", "🎤"],
  ["musical_note", "🎵"],
  ["notes", "🎶"],
  ["art", "🎨"],
  ["video_game", "🎮"],
  ["dart", "🎯"],
  ["game_die", "🎲"],
  ["jigsaw", "🧩"],
  ["globe_with_meridians", "🌐"],
  ["earth_americas", "🌎"],
  ["earth_europe_africa", "🌍"],
  ["earth_asia_australia", "🌏"],
  ["house", "🏠"],
  ["office", "🏢"],
  ["moneybag", "💰"],
  ["dollar", "💵"],
  ["credit_card", "💳"],
  ["chart", "💹"],
  ["white_circle", "⚪"],
  ["black_circle", "⚫"],
  ["red_circle", "🔴"],
  ["large_blue_circle", "🔵"],
  ["large_green_circle", "🟢"],
  ["large_yellow_circle", "🟡"],
  ["large_orange_circle", "🟠"],
  ["large_purple_circle", "🟣"],
  ["large_brown_circle", "🟤"],
  ["white_large_square", "⬜"],
  ["black_large_square", "⬛"],
  ["large_green_square", "🟩"],
  ["large_yellow_square", "🟨"],
  ["large_red_square", "🟥"],
  ["arrow_right", "➡️"],
  ["arrow_left", "⬅️"],
  ["arrow_up", "⬆️"],
  ["arrow_down", "⬇️"],
  ["arrow_upper_right", "↗️"],
  ["arrow_lower_right", "↘️"],
  ["arrows_counterclockwise", "🔄"],
  ["repeat", "🔁"],
  ["soon", "🔜"],
  ["top", "🔝"],
  ["new", "🆕"],
  ["ok", "🆗"],
  ["sos", "🆘"],
  ["cool", "🆒"],
  ["free", "🆓"],
  ["up", "🆙"],
  ["info", "ℹ️"],
  ["information_source", "ℹ️"],
  ["zero", "0️⃣"],
  ["one", "1️⃣"],
  ["two", "2️⃣"],
  ["three", "3️⃣"],
  ["four", "4️⃣"],
  ["five", "5️⃣"],
  ["six", "6️⃣"],
  ["seven", "7️⃣"],
  ["eight", "8️⃣"],
  ["nine", "9️⃣"],
  ["keycap_ten", "🔟"],
  ["dog", "🐶"],
  ["cat", "🐱"],
  ["mouse", "🐭"],
  ["rabbit", "🐰"],
  ["fox_face", "🦊"],
  ["bear", "🐻"],
  ["panda_face", "🐼"],
  ["unicorn_face", "🦄"],
  ["bee", "🐝"],
  ["honeybee", "🐝"],
  ["butterfly", "🦋"],
  ["turtle", "🐢"],
  ["octopus", "🐙"],
  ["whale", "🐳"],
  ["owl", "🦉"],
  ["eagle", "🦅"],
  ["penguin", "🐧"],
  ["seedling", "🌱"],
  ["evergreen_tree", "🌲"],
  ["deciduous_tree", "🌳"],
  ["palm_tree", "🌴"],
  ["cactus", "🌵"],
  ["cherry_blossom", "🌸"],
  ["rose", "🌹"],
  ["sunflower", "🌻"],
  ["four_leaf_clover", "🍀"],
  ["leaves", "🍃"],
  ["maple_leaf", "🍁"],
  ["checkered_flag", "🏁"],
  ["triangular_flag_on_post", "🚩"],
  ["white_flag", "🏳️"],
  ["rainbow-flag", "🏳️‍🌈"],
  ["pirate_flag", "🏴‍☠️"],
];

const SLACK_EMOJI_MAP = new Map<string, string>(SLACK_EMOJI_ENTRIES);

const UNICODE_TO_SLACK_MAP = new Map<string, string>();

for (const [name, unicode] of SLACK_EMOJI_ENTRIES) {
  if (!UNICODE_TO_SLACK_MAP.has(unicode)) {
    UNICODE_TO_SLACK_MAP.set(unicode, name);
  }
}

export const COMMON_PICKER_EMOJIS: ReadonlyArray<{
  emoji: string;
  name: string;
}> = [
  { emoji: "👍", name: "+1" },
  { emoji: "👎", name: "-1" },
  { emoji: "❤️", name: "heart" },
  { emoji: "😂", name: "joy" },
  { emoji: "🎉", name: "tada" },
  { emoji: "🚀", name: "rocket" },
  { emoji: "👀", name: "eyes" },
  { emoji: "✅", name: "white_check_mark" },
  { emoji: "🔥", name: "fire" },
  { emoji: "💯", name: "100" },
  { emoji: "🙏", name: "pray" },
  { emoji: "👏", name: "clap" },
  { emoji: "🤔", name: "thinking_face" },
  { emoji: "😎", name: "sunglasses" },
  { emoji: "🥳", name: "partying_face" },
  { emoji: "💡", name: "bulb" },
  { emoji: "⚡", name: "zap" },
  { emoji: "🐛", name: "bug" },
  { emoji: "⚠️", name: "warning" },
  { emoji: "📌", name: "pushpin" },
  { emoji: "🛠️", name: "hammer_and_wrench" },
  { emoji: "✨", name: "sparkles" },
  { emoji: "🙌", name: "raised_hands" },
  { emoji: "💪", name: "muscle" },
];

function flagFromIsoCode(code: string): string | null {
  if (!/^[a-z]{2}$/u.test(code)) {
    return null;
  }

  const first = 0x1f1e6 + code.charCodeAt(0) - 97;
  const second = 0x1f1e6 + code.charCodeAt(1) - 97;

  return String.fromCodePoint(first, second);
}

export function lookupStandardSlackEmoji(rawName: string): string | null {
  const withoutSkinTone = rawName
    .trim()
    .toLowerCase()
    .replace(/::skin-tone-[2-6]$/u, "");

  if (!withoutSkinTone) {
    return null;
  }

  const direct = SLACK_EMOJI_MAP.get(withoutSkinTone);

  if (direct) {
    return direct;
  }

  const underscored = withoutSkinTone.replace(/-/gu, "_");
  const fromUnderscore = SLACK_EMOJI_MAP.get(underscored);

  if (fromUnderscore) {
    return fromUnderscore;
  }

  if (underscored.startsWith("flag_")) {
    return flagFromIsoCode(underscored.slice(5));
  }

  return null;
}

export function normalizeSlackEmoji(rawName: string): string {
  const mapped = lookupStandardSlackEmoji(rawName);

  if (mapped) {
    return mapped;
  }

  const withoutSkinTone = rawName
    .trim()
    .toLowerCase()
    .replace(/::skin-tone-[2-6]$/u, "");

  const safeCustom = withoutSkinTone
    .replace(/[^a-z0-9_+-]/gu, "_")
    .slice(0, 30);

  return safeCustom.length > 0 ? `:${safeCustom}:` : "👍";
}

export function unicodeToSlackEmojiName(emoji: string): string {
  const trimmed = emoji.trim();

  if (trimmed.startsWith(":") && trimmed.endsWith(":") && trimmed.length > 2) {
    return trimmed
      .slice(1, -1)
      .toLowerCase()
      .replace(/[^a-z0-9_+-]/gu, "_");
  }

  const known = UNICODE_TO_SLACK_MAP.get(trimmed);

  if (known) {
    return known;
  }

  const cps = [...trimmed];

  if (cps.length === 2) {
    const c0 = cps[0]!.codePointAt(0) ?? 0;
    const c1 = cps[1]!.codePointAt(0) ?? 0;

    if (c0 >= 0x1f1e6 && c0 <= 0x1f1ff && c1 >= 0x1f1e6 && c1 <= 0x1f1ff) {
      const a = String.fromCharCode(97 + (c0 - 0x1f1e6));
      const b = String.fromCharCode(97 + (c1 - 0x1f1e6));

      return `flag-${a}${b}`;
    }
  }

  const withoutVs = trimmed.replace(/\ufe0f/gu, "");
  const knownNoVs = UNICODE_TO_SLACK_MAP.get(withoutVs);

  if (knownNoVs) {
    return knownNoVs;
  }

  return trimmed.slice(0, 30) || "+1";
}

export function replaceInlineSlackEmojis(text: string): string {
  return text.replace(
    /(^|[\s(>[\]"'«「❰])(:([a-zA-Z0-9_+-]+)(?:::skin-tone-[2-6])?:)/gu,
    (full, prefix: string, _token: string, rawName: string) => {
      const mapped = lookupStandardSlackEmoji(rawName);

      return mapped ? `${prefix}${mapped}` : full;
    },
  );
}
