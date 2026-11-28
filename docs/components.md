# Components

## General Rules

- Check the Base UI index at `https://base-ui.com/llms.txt` before building new UI. Wrap `@base-ui/react/<name>` when a matching primitive exists instead of re-implementing its behavior.
- Import every component through its folder barrel (`@components/Icon`, `../IconButton`), never its implementation file (see [frontend.md](frontend.md#module-entry-points)).
- Base UI owns modal focus trapping, scroll lock, `Escape` handling, focus return, and overlay keyboard navigation across `Menu`, `Dialog`, `AlertDialog`, `Drawer`, `Select`, and `Toast`. Do not re-implement those mechanics in wrappers.
- Compose class names with `cn` from `@/lib` (`packages/web/src/lib/cn.ts`). Do not add `tailwind-merge`.
- Write to the clipboard only through `Clipboard` from `@/lib` (`packages/web/src/lib/clipboard.ts`).
- **Optional props**: a prop forwarded unchanged declares `| undefined` (`onOpenLink?: ((href: string) => void) | undefined`) to satisfy `exactOptionalPropertyTypes` without conditional spreads. A prop with a destructuring default may omit `| undefined`.

## Consumer Rules and Layering

- **Icon**: route every icon through `@components/Icon` instead of importing Lucide directly (`Checkbox` is the sole exception).
- **ScrollArea**: use `ScrollArea` instead of native `overflow-x: auto` for `CodeBlock`, Markdown tables, and display math. The viewport stays out of the Tab order by default, which suits popups that own keyboard navigation. Pass `viewportTabIndex={0}` on a page-level scroller whose content has no focusable descendants, so keyboard users can still scroll it; that opt-in also shows the focus ring. Pass `landmark` only on page-level scrollers; repeated blocks stay `role="group"`.
- **Overlay layering (`--z-modal` vs `--z-dropdown`)**: `Menu` and `Select` use `--z-modal` and must mount after a `Dialog` or `Drawer` viewport portal so they stay above the modal scrim. Use `--motion-duration-effects-fast` and `--motion-easing-standard` for popup transitions, never raw values.
- **Popover**: pass an explicit `anchor` ref when anchoring to a container that holds interactive children (such as a `<form>`) so the container never receives `role="button"`.
- **AlertDialog**: closes on either button click; an asynchronous confirmation must control `open` and block closing in `onOpenChange` until work finishes.
- **Drawer**: use `useInsideDrawer` so page-level gestures do not claim the drawer swipe area.
- **Toast**: `ToastProvider` mounts once at `packages/web/src/main.tsx`. Report feedback through `showError` / `showWarning` from `packages/web/src/lib/toast.ts`, and keep custom CSS variables prefixed `--toast-stack-*` so they do not collide with Base UI's `--toast-*`.
- **Forms**: wrap `Input` and `Select` in `Field` inside `Form` for submit validation (`nativeLabel={false}` for button triggers such as `Select`). `Checkbox` is not a `Field` and is excluded from `Form.onFormSubmit`. Keep `RadioGroup` `value` controlled with `null` for "nothing selected", and wire item labels through `aria-labelledby`.
- **Markdown**: `Markdown.module.css` is the sole exception to global UI tokens and owns local `--md-*` scales and colors. Do not replace them with global UI tokens.
