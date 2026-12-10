{
    pkgs,
    inputs,
    ...
}:

let
    # Follows the playwright revision that devenv.lock pins.
    chrome = "${pkgs.playwright-driver.browsers}/chromium-*/chrome-linux64/chrome";

    # jscpd is not in nixpkgs, so the shell builds the upstream flake package from the Rust sources.
    jscpd = inputs.jscpd.packages.${pkgs.stdenv.hostPlatform.system}.jscpd;
in
{
    languages.javascript = {
        enable = true;
        # The engines field of @earendil-works/pi-coding-agent requires Node 22.19 or newer.
        package = pkgs.nodejs_24;
        pnpm.enable = true;
    };

    packages = with pkgs; [
        # Storybook's Vitest browser mode launches Chromium through Playwright.
        playwright-driver.browsers
        jscpd
    ];

    env = {
        # Use the nixpkgs browsers and keep pnpm from downloading an unusable
        # copy into node_modules.
        PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
        PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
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
    '';
}
