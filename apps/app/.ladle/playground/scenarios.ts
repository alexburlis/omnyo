import type { ComposerSample } from "./settings";

export const branchName =
  "feature/restore-station-search-after-reconnecting-to-the-regional-timetable";

export const modelName = "Claude Opus 4.6 · Extended thinking";

export const projectName =
  "Atlas · International railway timetable and station accessibility";

export const longTitle =
  "Restore station search after the overnight timetable update reconnects";

const file =
  "packages/atlas-search/src/clients/regional-timetable/__fixtures__/stations/international/Strasbourg-Central-Kehl-border-crossing-platform-accessibility.json";

const checks = [
  [
    "Recent searches",
    "Open search twice without selecting a result",
    "The three recent stations stay in their previous order. A cancelled search never replaces the last destination.",
  ],
  [
    "Platform changes",
    "Move the selected train to a different platform",
    "The departure board updates in place. The selected station and the map camera stay fixed.",
  ],
  [
    "Offline results",
    "Disconnect after the first page of results loads",
    "Local matches remain available. The list shows when it was last refreshed and offers a retry once the connection returns.",
  ],
  [
    "Step-free routes",
    "Disable the only lift on the east concourse",
    "The accessible route now goes through the west entrance. The walking estimate includes the extra crossing.",
  ],
  [
    "Keyboard focus",
    "Press Escape while the second result is selected",
    "Focus returns to the search field. A second Escape closes the list and restores the map bounds.",
  ],
  [
    "Station aliases",
    "Compare München, Muenchen and Munich",
    "All three queries resolve to the same station. The label keeps its local spelling and the result appears only once.",
  ],
  [
    "Transfer windows",
    "Set the minimum connection time to twelve minutes",
    "The short connection drops out of the results. The next available train leaves at 18:47 from platform 6.",
  ],
  [
    "Midnight service",
    "Follow a train through the daylight saving change",
    "The date changes at midnight local time. Repeated departures show their UTC offset and keep distinct trip IDs.",
  ],
  [
    "Map bounds",
    "Pan to the edge of the city before opening search",
    "The nearest visible stop is still in view when the sheet opens. Closing it restores the original zoom level.",
  ],
  [
    "Pinned stations",
    "Pin a station with a long bilingual name",
    "The list clips the second name on narrow screens. The detail view and screen reader both include the full name.",
  ],
  [
    "Regional tickets",
    "Switch from an express ticket to a regional pass",
    "The route keeps the destination and excludes express trains. A message explains why the journey now takes longer.",
  ],
  [
    "Screen readers",
    "Read the entire list with the keyboard hidden",
    "The label includes the station, direction and departure time. The announcement runs once per selection.",
  ],
  [
    "Late responses",
    "Return the first search after the second one finishes",
    "Only the results for the current text appear. The old response cannot replace a newer selection.",
  ],
];

const routes = [
  "Basel SBB → Strasbourg",
  "Berlin Hbf → Poznań Główny",
  "Paris Est → München Hbf",
];

const report = checks.map(
  ([topic, , result], index) => `${index + 1}. ${topic}\n${result}`,
);

const requests = checks.map(([, action]) => action + ".");

export const draftText = [
  "Before the next timetable update, reproduce the slow connection on a phone. Keep the station sheet open while switching between Wi-Fi and cellular data. Use the same route on desktop so I can compare the two results.",
  "Please check these cases in order.",
  ...requests.slice(0, 7).map((text, index) => `${index + 1}. ${text}`),
  "Use the full station record from " +
    file +
    " and include the before and after screenshots. Leave my pinned stations and search history intact.",
].join("\n");

export const followUps = [
  "Check the search field with a screen reader",
  "Try a station with a long name",
  "Test Escape with the sidebar open",
];

export const longQueue = [
  "Try München Hauptbahnhof on a slow connection and keep the last selected platform in view when the results refresh.",
  "Compare the first three results with and without a recent destination.",
  "> Closing it restores the original zoom level.\n\nDoes that also work when I rotate the phone?",
  [
    "Check the following route changes after restoring the session.",
    ...report.slice(0, 6),
  ].join("\n\n"),
  ...requests,
  "Summarize the remaining regressions and attach the comparison for each route.",
];

export const history = checks.map(([topic, action, result], index) => ({
  prompt:
    index === 4
      ? draftText
      : index === 10
        ? [
            draftText,
            "After that, repeat the run on the overnight service. Keep the time zone fixed when you cross the border, then change it halfway through the trip. The station name should stay in the local language even as times switch. Please check the first and last departures on the night the clocks change. Does the notice explain why the same departure time appears twice? I also need the screen reader output in both languages and the departure time as it appears on the ticket.\n\nUse the regional pass for the second trip. Make sure a missed connection updates the walking time, the platform number, and the final arrival together. Record the first point at which the two clients disagree, including how long the old information remains on screen.",
            ...requests.slice(-6),
          ].join("\n\n")
        : `${action}. Use ${routes[index % routes.length]} and compare the phone with the desktop. Can I still get back to the original map without losing the selected trip?`,
  reply:
    index === 11
      ? routes
          .map((route, i) =>
            [
              route,
              ...report.map(
                (line, j) =>
                  line +
                  " " +
                  ["Phone check.", "Desktop run.", "Return trip."][i] +
                  " " +
                  [
                    "Passed with a saved itinerary.",
                    "Passed after a cold start.",
                    "Retested with a regional pass.",
                    "Needs a second check offline.",
                  ][(i + j) % 4],
              ),
            ].join("\n\n"),
          )
          .join("\n\n")
      : index === 4 || index === 8
        ? report.slice(index - 4, index + 5).join("\n\n")
        : `${topic} · ${routes[index % routes.length]}\n\n${result}\n\nI checked the same trip at both widths. Returning to the map preserves the selected train, the zoom and the departure time.`,
}));

export const moreProjects = [
  projectName,
  "Fare estimates",
  "Mobile navigation",
  "Fahrplanauskunft",
  "Station directory",
  "Regional connections",
  "Wayfinding",
  "Transport public du Grand Est",
  "Accessibility",
  "Night trains",
  "乗換案内",
  "Ticket validation",
  "Service alerts",
];

export const additionalChats = checks.flatMap(([topic, action, result], i) =>
  routes.map((route, j) => ({
    title: [
      topic + " on mobile",
      "Check " + topic.toLowerCase(),
      topic + " · " + route,
    ][j],
    project: moreProjects[i],
    prompt: action + " on " + route + ".",
    reply: result,
  })),
);

const stations = [
  "Basel SBB",
  "Freiburg",
  "Strasbourg",
  "München Hbf",
  "Berlin Hbf",
  "Paris Est",
  "Poznań Główny",
  "Zürich HB",
  "Karlsruhe",
  "Offenburg",
  "Bruxelles-Midi",
  "Frankfurt Flughafen",
  "Baden-Baden",
  "Mulhouse",
  "Stuttgart",
  "Lyon Part-Dieu",
  "Hamburg-Altona",
  "Wien Hbf",
];

export const childChats = stations.flatMap((station, i) =>
  checks.slice(0, 4).map(([topic, action, result]) => ({
    parent: i < 17 ? 0 : 1,
    title: station + " · " + topic,
    prompt: action + " at " + station + ".",
    reply: result,
  })),
);

export function glanceExample(key: ComposerSample) {
  switch (key) {
    case "glance":
      return {
        headline: "Checking station search after a network change",
        outcome:
          "I’m testing what happens when the timetable reconnects while you’re choosing a station.",
        evidence:
          "Two routes passed. The last check switches from Wi-Fi to cellular during a search.",
      };
    case "archive":
      return {
        headline: "Station search keeps your place on the map",
        outcome:
          "Reconnecting now preserves the selected station and zoom level.",
        evidence:
          "All three routes passed the offline, keyboard and platform checks.",
      };
    case "review":
    case "recap":
      return {
        headline:
          "Station search keeps your place on the map when the overnight timetable reconnects, even if an earlier search finishes last",
        outcome:
          "I fixed a race between the cached and live timetables. Switching networks during a search now keeps the selected station, zoom level and keyboard focus, even when a late response arrives from the previous route.",
        evidence:
          "The reconnect checks passed on " +
          routes.join(", ") +
          ". I also checked keyboard navigation, platform changes and step-free transfers using " +
          file +
          ".",
      };
  }
}

export function scenario(key: ComposerSample) {
  const full = key === "pressure";
  const question = full || key === "question";
  const labels = full || key === "labels";

  return {
    question,
    labels,
    busy: full || key === "sidebar",
    history: full || key === "history" || Boolean(glanceExample(key)),
    draft: full || key === "draft" || key === "review",
    queued: question || key === "queued" || key === "recovery",
  };
}
