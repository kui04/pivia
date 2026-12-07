# Components

## General Rules

- Check the Base UI index at `https://base-ui.com/llms.txt` before building new UI. Wrap `@base-ui/react/<name>` when a matching primitive exists instead of re-implementing its behavior.
- Base UI owns modal focus trapping, scroll lock, `Escape` handling, focus return, and overlay keyboard navigation across `Menu`, `Dialog`, `AlertDialog`, `Drawer`, `Select`, and `Toast`. Do not re-implement those mechanics in wrappers.
- Compose class names with `cn` from `@/shared/utils`. Do not add `tailwind-merge`.
- Write to the clipboard only through `Clipboard` from `@/shared/utils`.

## Consumer Rules and Layering

- **Icon**: route every icon through `@components/Icon` instead of importing Lucide directly (`Checkbox` is the sole exception).
- **Breadcrumb**: pass `aria-label` to `Breadcrumb`, render interactive ancestor segments with `render={<button type="button" />}`, compose `BreadcrumbEllipsis` as a `Menu` trigger for collapsed segments, and end with `BreadcrumbPage`.
- **ScrollArea**: use `ScrollArea` instead of native `overflow-x: auto`. The viewport stays keyboard-scrollable but draws no focus ring; the scroll position is the feedback. Pass `viewportTabIndex={-1}` inside popups that own keyboard navigation (`Menu`). Pass `landmark` only on page-level scrollers; repeated blocks stay `role="group"`.
- **Overlay layering (`--z-modal` vs `--z-dropdown`)**: `Menu` and `Select` use `--z-modal` and must mount after a `Dialog` or `Drawer` viewport portal so they stay above the modal scrim.
- **Popover**: pass an explicit `anchor` ref when anchoring to a container that holds interactive children (such as a `<form>`) so the container never receives `role="button"`.
- **AlertDialog**: closes on either button click; an asynchronous confirmation must control `open` and block closing in `onOpenChange` until work finishes.
- **Drawer**: use `useInsideDrawer` so page-level gestures do not claim the drawer swipe area.
- **Toast**: `ToastProvider` mounts once in `packages/web/src/app/providers.tsx`. Report feedback through `showError` / `showWarning` from `packages/web/src/core/toast.ts`, and keep custom CSS variables prefixed `--toast-stack-*` so they do not collide with Base UI's `--toast-*`.
- **LoadingIndicator**: `status` owns the meaning — `loading` animates, `done` and `error` stand still, and `error` paints the error color. Choose the `kind` that names the step; do not add motion of your own.
- **Forms**: wrap `Input` and `Select` in `Field` inside `Form` for submit validation (`nativeLabel={false}` for button triggers such as `Select`). `Checkbox` is not a `Field` and is excluded from `Form.onFormSubmit`. Keep `RadioGroup` `value` controlled with `null` for "nothing selected", and wire item labels through `aria-labelledby`.
- **Markdown**: `Markdown.module.css` is the sole exception to global UI tokens and owns local `--md-*` scales and colors. Do not replace them with global UI tokens.
