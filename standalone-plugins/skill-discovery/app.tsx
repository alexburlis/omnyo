import { definePluginApp } from "@omnyo/plugin-sdk/app";
import { SkillLibraryPage } from "./library-page";
import { CuratedPicker, curatedPopupId } from "./curated-picker";
import { SkillPackImportOverlay } from "./pack-import-popover";
import "./app.css";

type IconArtworkProps = { className?: string };

function LibraryArtwork({ className }: IconArtworkProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 6C10 4 7 3.5 3.5 4A1.7 1.7 0 0 0 2 5.7V17a1.5 1.5 0 0 0 1.7 1.5C7 18 10 18.5 12 20.5c2-2 5-2.5 8.3-2A1.5 1.5 0 0 0 22 17V5.7A1.7 1.7 0 0 0 20.5 4C17 3.5 14 4 12 6v14.5" />
    </svg>
  );
}

function RefreshArtwork({ className }: IconArtworkProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 7v5h-5M4 17v-5h5M6.2 6a8 8 0 0 1 13.5 4M4.3 14A8 8 0 0 0 17.8 18" />
    </svg>
  );
}

export default definePluginApp((app) => {
  app.experimental_icons.register({ name: "skill-discovery-library", component: LibraryArtwork });
  app.experimental_icons.register({ name: "skill-discovery-refresh", component: RefreshArtwork });
  app.composer.customize({
    id: "curated-skills",
    scopes: ["new-thread", "thread"],
    experimental_popups: [{ id: curatedPopupId, label: "Find skills", component: CuratedPicker }],
    plusMenu: [
      {
        id: "find-skills",
        label: "Find skills",
        icon: "skill-discovery-library",
        run: ({ composer }) => {
          composer.experimental_openPopup(curatedPopupId);
        },
      },
    ],
  });
  app.slots.navPanel({
    id: "browse",
    title: "Skills",
    icon: "skill-discovery-library",
    path: "browse",
    component: SkillLibraryPage,
  });
  app.slots.experimental_appOverlay({
    id: "skill-pack-import",
    component: SkillPackImportOverlay,
  });
});
