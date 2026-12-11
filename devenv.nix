{
    pkgs,
    config,
    inputs,
    ...
}:

let
    # Follows the playwright revision that devenv.lock pins.
    chrome = "${pkgs.playwright-driver.browsers}/chromium-*/chrome-linux64/chrome";

    # jscpd is not in nixpkgs, so the shell builds the upstream flake package from the Rust sources.
    jscpd = inputs.jscpd.packages.${pkgs.stdenv.hostPlatform.system}.jscpd;

    # rustfmt.toml enables unstable options (imports_granularity, group_imports),
    # which stable rustfmt rejects. Only rustfmt comes from nightly; rustc, cargo
    # and clippy stay on the locked stable toolchain.
    rustOverlayPkgs = pkgs.extend inputs.rust-overlay.overlays.default;
    nightlyRustfmt = rustOverlayPkgs.rust-bin.nightly.latest.rustfmt;
    rustToolchain = config.languages.rust.toolchainPackage;
in
{
    languages.javascript = {
        enable = true;
        # The engines field of @earendil-works/pi-coding-agent requires Node 22.19 or newer.
        package = pkgs.nodejs_24;
        pnpm.enable = true;
    };

    languages.rust = {
        enable = true;
        channel = "stable";
        mold.enable = true;
        # pie_web is a wasm32 cdylib; nix ships only the host std by default.
        targets = [ "wasm32-unknown-unknown" ];
        toolchain.rustfmt = nightlyRustfmt;
    };

    packages = with pkgs; [
        # Storybook's Vitest browser mode launches Chromium through Playwright.
        playwright-driver.browsers
        jscpd

        # GPUI's Linux system dependencies; complete list and feature table:
        # https://github.com/zed-industries/gpui/blob/main/docs/src/platforms/linux.md
        # build-essential comes from stdenv, and the Vulkan driver is a host concern.
        fontconfig
        # libxkbcommon ships xkbcommon.pc and xkbcommon-x11.pc, covering both Debian packages.
        libxkbcommon
        # zed-font-kit probes freetype2 through pkg-config, though the docs do not list it.
        freetype
        libxcb
        pkg-config
        vulkan-loader
        wayland
    ];

    env = {
        # Use the nixpkgs browsers and keep pnpm from downloading an unusable
        # copy into node_modules.
        PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
        PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";

        # cargo-fmt resolves RUSTFMT before the rustfmt beside cargo, so plain
        # `cargo fmt` formats with the nightly binary too.
        RUSTFMT = "${nightlyRustfmt}/bin/rustfmt";
    };

    # Browser state can hold cookies and tokens, so keep every path in the project
    # state. The user config and the runtime directory would leave the project.
    scripts.agent-browser.exec = ''
        : "''${DEVENV_STATE:?DEVENV_STATE is unset, run inside the devenv shell}"
        state="$DEVENV_STATE/agent-browser"
        mkdir -p "$state/home" "$state/run" "$state/sockets" "$state/profile" "$state/downloads" "$state/screenshots"
        chmod 700 "$state/run"
        export HOME="$state/home"
        export XDG_RUNTIME_DIR="$state/run"
        export AGENT_BROWSER_SOCKET_DIR="$state/sockets"
        export AGENT_BROWSER_PROFILE="$state/profile"
        export AGENT_BROWSER_DOWNLOAD_PATH="$state/downloads"
        export AGENT_BROWSER_SCREENSHOT_DIR="$state/screenshots"
        chromePath="$(echo ${chrome})"
        [ -x "$chromePath" ] || { echo "no Chromium matches ${chrome}" >&2; exit 1; }
        export AGENT_BROWSER_EXECUTABLE_PATH="$chromePath"
        exec ${pkgs.agent-browser}/bin/agent-browser "$@"
    '';

    git-hooks.hooks = {
        nixfmt = {
            enable = true;
            settings = {
                width = 120;
                indent = 4;
            };
        };
        deadnix.enable = true;
        statix.enable = true;

        rustfmt = {
            enable = true;
            packageOverrides = {
                cargo = rustToolchain;
                rustfmt = nightlyRustfmt;
            };
        };

        clippy = {
            enable = true;
            packageOverrides = {
                cargo = rustToolchain;
                clippy = rustToolchain;
            };
            settings = {
                allFeatures = true;
                denyWarnings = true;
                extraArgs = "--all-targets";
            };
        };

        # One cargo invocation targets one platform, so the wasm members need their own
        # hook. pie_protocol and pie_client are listed explicitly because pie_web does not
        # depend on them transitively yet; keep them covered until those edges return.
        # Manifest changes can break the wasm graph, so Cargo.toml and Cargo.lock trigger the
        # hook too.
        clippy-wasm = {
            enable = true;
            entry = "cargo clippy -p pie_protocol -p pie_client -p pie_web --target wasm32-unknown-unknown --all-targets -- -D warnings";
            files = "(\\.rs|Cargo\\.(toml|lock))$";
            language = "system";
            pass_filenames = false;
        };

        eslint = {
            enable = true;
            # prek splits a hook's files into one batch per core. Every type-aware
            # eslint process loads the TypeScript projects, so concurrent batches
            # exhaust memory. Run the hook as one process instead.
            require_serial = true;
            settings = {
                binPath = "./node_modules/.bin/eslint";
                extensions = "\\.(js|mjs|cjs|ts|tsx)$";
            };
        };

        prettier = {
            enable = true;
            types_or = [
                "javascript"
                "jsx"
                "ts"
                "tsx"
                "css"
                "html"
                "json"
                "markdown"
                "toml"
                "yaml"
            ];
            excludes = [ "^pnpm-lock\\.yaml$" ];
            settings.binPath = "./node_modules/.bin/prettier";
        };
    };

    enterTest = ''
        pnpm typecheck
        pnpm lint
        pnpm test

        # pie_web needs the wasm target, so host commands exclude it.
        cargo check --workspace --exclude pie_web
        cargo check -p pie_protocol -p pie_client --target wasm32-unknown-unknown --all-targets
        cargo check -p pie_web --target wasm32-unknown-unknown
        cargo test --workspace --exclude pie_web
    '';
}
