# Omnyo Customizer

Click the Omnyo Customizer toggle (a cursor selecting a dashed box) among the bottom-right footer icons, then click any visible part of Omnyo. The "Change this part of Omnyo" dialog opens near the top of the window and keeps the picked element outlined behind it; in a narrow window it opens as a bottom sheet instead. Its first row names what you picked, such as "Button Archive thread in Sidebar › Threads"; hover the row for the tag and size. Describe the change in the composer below, which works like the New chat composer (attachments, model and folder choices); sending starts a new chat that makes the change. Closing the dialog keeps what you typed and attached for your next pick. Click the toggle again, choose Stop or press Escape to stop picking; Pick again in the dialog chooses another element.

The chat receives your request plus the element's role, accessible name, the named panels around it, source-searchable hooks (data attribute names and stable ids), bounded visible text, geometry and page context. Form values, editable text and the Customizer's own markup are excluded.

Settings → Plugins → Omnyo Customizer → Chat defaults selects an existing ready folder and the default provider, model and reasoning level. Until you save defaults, the dialog uses the composer's usual project and model. If the saved folder is no longer available, the dialog says so and links to these settings. In a folder that is not Omnyo's source code, the chat is asked to make the change with settings, a theme or a plugin.

CLI: `omnyo self-improvement config --json`, `omnyo self-improvement targets --json`, and `omnyo self-improvement configure '{"environmentId":"<env_id>","providerId":"<provider_id>","model":"<model_id>","reasoningLevel":"medium"}'`. The same operations are available through plugin RPC `config`, `targets`, and `save`.

Selection works in the Omnyo document. Embedded browser frames are separate documents. No agent runs until you send the draft.
