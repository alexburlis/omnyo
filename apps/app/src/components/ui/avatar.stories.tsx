import { Avatar, AvatarFallback, AvatarImage } from "@omnyo/shared-ui/avatar";
import { Icon } from "@omnyo/shared-ui/icon";
import { PluginBrandIcon } from "@omnyo/shared-ui/plugin-icon";
import {
  CatalogPage,
  Example,
  Facts,
  Guide,
  Section,
  Specimen,
  SpecimenGrid,
  Stage,
} from "../../../.ladle/catalog/catalog-page";
import { AvatarExample } from "../../../.ladle/catalog/examples/avatar";
import avatarSource from "../../../.ladle/catalog/examples/avatar.tsx?raw";

export default { title: "components/Avatar" };

/** Inline images keep the page free of network calls. */
const PORTRAIT =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'%3E%3Crect width='40' height='40' fill='%23c7d2fe'/%3E%3Ccircle cx='20' cy='16' r='7' fill='%236366f1'/%3E%3Cpath d='M6 40c2-10 10-14 14-14s12 4 14 14z' fill='%236366f1'/%3E%3C/svg%3E";

const PLUGIN_LOGO =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect width='24' height='24' rx='6' fill='%230ea5e9'/%3E%3Cpath d='M7 12h10M12 7v10' stroke='white' stroke-width='2.5' stroke-linecap='round'/%3E%3C/svg%3E";

const PLUGIN_GLYPH =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 2l3 7h7l-5.5 4.5L18.5 21 12 16.5 5.5 21l2-7.5L2 9h7z'/%3E%3C/svg%3E";

const BROKEN_IMAGE = "data:image/png;base64,AAAA";

export function Overview() {
  return (
    <CatalogPage id="avatar">
      <Guide
        use={[
          "A person next to their name: an account, a commenter, a sharing list.",
          "A small round mark that falls back to initials or an icon when there is no image.",
          "A plugin's icon, which may be a named glyph or an image: use the plugin icon.",
        ]}
        avoid={[
          "A glyph from the interface: use Icon.",
          "A file or its preview: use Attachment chip.",
          "A count or a label: use Badge and pill.",
        ]}
      />
      <Example
        source={avatarSource}
        note="Always give an AvatarFallback. It shows while the image loads, and when there is no image or it fails."
      >
        <AvatarExample />
      </Example>
      <Section
        title="Variants"
        note="The image and the fallback sit in the same circle, so the layout does not move when the image arrives."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            <Specimen label="Image">
              <Avatar className="size-10">
                <AvatarImage src={PORTRAIT} alt="" />
                <AvatarFallback className="text-xs font-medium text-muted-foreground">
                  SR
                </AvatarFallback>
              </Avatar>
            </Specimen>
            <Specimen label="No image: initials">
              <Avatar className="size-10">
                <AvatarFallback className="text-xs font-medium text-muted-foreground">
                  SR
                </AvatarFallback>
              </Avatar>
            </Specimen>
            <Specimen label="Image fails to load: initials">
              <Avatar className="size-10">
                <AvatarImage src={BROKEN_IMAGE} alt="" />
                <AvatarFallback className="text-xs font-medium text-muted-foreground">
                  SR
                </AvatarFallback>
              </Avatar>
            </Specimen>
            <Specimen label="An icon, for something that is not a person">
              <Avatar className="size-10">
                <AvatarFallback>
                  <Icon
                    name="Bot"
                    aria-hidden="true"
                    className="size-5 text-muted-foreground"
                  />
                </AvatarFallback>
              </Avatar>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Sizes"
        note="The default is 40 px. Pass a size class to fit the row, and a text size for the initials. It does not change on touch."
      >
        <Stage>
          <SpecimenGrid minWidth="9rem">
            <Specimen label="size-5, 20 px: in a thread of comments">
              <Avatar className="size-5">
                <AvatarFallback className="text-2xs font-medium text-muted-foreground">
                  SR
                </AvatarFallback>
              </Avatar>
            </Specimen>
            <Specimen label="size-6, 24 px: in a list of people">
              <Avatar className="size-6">
                <AvatarFallback className="text-2xs font-medium text-muted-foreground">
                  SR
                </AvatarFallback>
              </Avatar>
            </Specimen>
            <Specimen label="Default, 40 px: on a page">
              <Avatar>
                <AvatarFallback className="text-xs font-medium text-muted-foreground">
                  SR
                </AvatarFallback>
              </Avatar>
            </Specimen>
          </SpecimenGrid>
        </Stage>
      </Section>
      <Section
        title="Names"
        note="A screen reader reads the image alt, or the initials when there is no image. Name the whole Avatar, so it says the same either way."
      >
        <Facts
          columns={["The avatar is", "Do this"]}
          rows={[
            [
              "Next to the person's name",
              'Put aria-hidden="true" on the Avatar and alt="" on AvatarImage, so the name is read once.',
            ],
            [
              "On its own",
              'Put role="img" and aria-label with the person\'s name on the Avatar.',
            ],
          ]}
        />
      </Section>
      <Section
        title="Plugin icon"
        note="PluginBrandIcon draws a plugin's icon from what its manifest gives it. Always pass a size class, because an image has no size of its own."
      >
        <Stage>
          <SpecimenGrid minWidth="10rem">
            <Specimen label="A named glyph">
              <PluginBrandIcon
                icon="Workflow"
                iconUrl={null}
                iconTinted={false}
                className="size-6"
              />
            </Specimen>
            <Specimen label="An image">
              <PluginBrandIcon
                icon="Workflow"
                iconUrl={PLUGIN_LOGO}
                iconTinted={false}
                className="size-6"
              />
            </Specimen>
            <Specimen label="An image as a mask, in the text color">
              <PluginBrandIcon
                icon="Workflow"
                iconUrl={PLUGIN_GLYPH}
                iconTinted
                className="size-6 text-muted-foreground"
              />
            </Specimen>
            <Specimen label="No icon at all: Zap">
              <PluginBrandIcon
                icon={null}
                iconUrl={null}
                iconTinted={false}
                className="size-6"
              />
            </Specimen>
            <Specimen label="Image fails to load: the named glyph">
              <PluginBrandIcon
                icon="Workflow"
                iconUrl={BROKEN_IMAGE}
                iconTinted={false}
                className="size-6"
              />
            </Specimen>
          </SpecimenGrid>
        </Stage>
        <p className="max-w-2xl text-sm text-muted-foreground">
          The plugin icon is always hidden from screen readers. Put the
          plugin&apos;s name in text beside it.
        </p>
      </Section>
    </CatalogPage>
  );
}
