{
  description = "MediaViewer application and checks";

  inputs = {
    nixpkgs.url = "github:cachix/devenv-nixpkgs/rolling";
    git-hooks = {
      url = "github:cachix/git-hooks.nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs = {
    self,
    nixpkgs,
    git-hooks,
  }: let
    systems = [
      "x86_64-linux"
      "aarch64-linux"
      "x86_64-darwin"
      "aarch64-darwin"
    ];
    forAllSystems = nixpkgs.lib.genAttrs systems;
  in {
    packages = forAllSystems (system: let
      pkgs = nixpkgs.legacyPackages.${system};
      inherit (pkgs) lib;
      frontend = pkgs.buildNpmPackage {
        pname = "mediaviewer-frontend";
        version = "1.0.0";
        src = lib.fileset.toSource {
          root = ./.;
          fileset = lib.fileset.unions [
            ./package.json
            ./package-lock.json
          ];
        };
        npmDepsHash = "sha256-2NuTi1ZM81j+NMKfrLetVjg5vjeXd6CLhY4GeAKvT7U=";
        npmFlags = ["--ignore-scripts"];
        dontNpmBuild = true;
        installPhase = ''
          runHook preInstall
          mkdir -p "$out/lib"
          cp -r node_modules "$out/lib/node_modules"
          runHook postInstall
        '';
      };
      pythonFor = withDevDependencies:
        pkgs.python3.withPackages (ps: let
          # Keep application-only pins from rebuilding the nixpkgs Python package set.
          fromLock = name: dependencies: let
            package =
              lib.findFirst (package: package.name == name) null
              (fromTOML (builtins.readFile ./uv.lock)).package;
            wheel = lib.findFirst (wheel: lib.hasSuffix "-none-any.whl" wheel.url) null package.wheels;
          in
            ps.buildPythonPackage {
              pname = name;
              inherit (package) version;
              format = "wheel";
              src = pkgs.fetchurl {
                inherit (wheel) url hash;
              };
              inherit dependencies;
              doCheck = false;
            };
        in
          with ps;
            [
              boto3
              python-dateutil
              djangorestframework
              (fromLock "pytz" [])
              requests
              django-widget-tweaks
              (fromLock "django-extensions" [django])
              (fromLock "secure" [])
              (fromLock "django-grappelli" [django])
              pillow
              (fromLock "gunicorn" [packaging])
              django
              (fromLock "django-htmx" [asgiref django])
              psycopg2
            ]
            ++ lib.optionals withDevDependencies [
              (fromLock "django-debug-toolbar" [django sqlparse])
              (fromLock "django-silk" [django (fromLock "gprof2dot" []) sqlparse])
            ]);
      mkMediaviewer = python:
        pkgs.stdenvNoCC.mkDerivation {
          pname = "mediaviewer";
          version = "0.1.0";
          src = lib.fileset.toSource {
            root = ./.;
            fileset = lib.fileset.unions [
              ./manage.py
              ./gunicorn.conf.py
              (lib.fileset.fileFilter (file: file.hasExt "py" && file.name != "local_settings.py") ./mysite)
              (lib.fileset.difference
                (lib.fileset.fileFilter (file: file.hasExt "py") ./mediaviewer)
                ./mediaviewer/tests)
              ./mediaviewer/templates
              ./mediaviewer/static/assets
              ./mediaviewer/static/passwordless
            ];
          };
          nativeBuildInputs = [pkgs.makeWrapper];
          dontBuild = true;
          installPhase = ''
            runHook preInstall
            app="$out/share/mediaviewer"
            mkdir -p "$app" "$out/bin"
            cp -r . "$app"
            substituteInPlace "$app/mysite/settings.py" \
              --replace-fail 'SECRET_FILE = os.path.join(BASE_DIR, "secret.txt")' \
                'SECRET_FILE = os.environ["MV_SECRET_FILE"]' \
              --replace-fail 'STATIC_ROOT = WEB_ROOT / "mv" / "static"' \
                'STATIC_ROOT = Path(os.environ["MV_STATIC_ROOT"])'
            substituteInPlace "$app/mysite/docker_settings.py" \
              --replace-fail 'STATICFILES_DIRS += ("/node/node_modules",)' ""
            echo 'STATICFILES_DIRS += ("${frontend}/lib/node_modules",)' >> "$app/mysite/settings.py"

            mkdir -p "$TMPDIR/logs"
            PYTHONDONTWRITEBYTECODE=1 \
            MV_SECRET_FILE="$TMPDIR/secret.txt" \
            MV_LOG_DIR="$TMPDIR/logs" \
            MV_STATIC_ROOT="$out/share/mediaviewer/static" \
            SKIP_LOADING_TVDB_CONFIG=1 \
              ${python}/bin/python "$app/manage.py" collectstatic --no-input

            wrapperArgs=(
              --prefix PYTHONPATH : "$app"
              --set-default DJANGO_SETTINGS_MODULE mysite.settings
              --set-default PYTHONDONTWRITEBYTECODE 1
              --set-default MV_STATIC_ROOT "$out/share/mediaviewer/static"
              --run 'umask 077
                state="''${XDG_STATE_HOME:-$HOME/.local/state}/mediaviewer"
                export MV_SECRET_FILE="''${MV_SECRET_FILE:-$state/secret.txt}"
                export MV_LOG_DIR="''${MV_LOG_DIR:-$state/logs}"
                export MV_WEB_ROOT="''${MV_WEB_ROOT:-$state/www}"
                mkdir -p "$(dirname "$MV_SECRET_FILE")" "$MV_LOG_DIR" "$MV_WEB_ROOT"'
            )
            makeWrapper ${python}/bin/gunicorn "$out/bin/mediaviewer" \
              "''${wrapperArgs[@]}" --chdir "$app" \
              --add-flags "--config $app/gunicorn.conf.py mysite.wsgi"
            makeWrapper ${python}/bin/python "$out/bin/mediaviewer-manage" \
              "''${wrapperArgs[@]}" --add-flags "$app/manage.py"
            runHook postInstall
          '';
          meta = {
            description = "Django application for tracking TV shows and movies";
            mainProgram = "mediaviewer";
            platforms = systems;
          };
        };
      mediaviewer = mkMediaviewer (pythonFor true);
    in
      {
        inherit mediaviewer;
        mediaviewer-prod = mkMediaviewer (pythonFor false);
        default = mediaviewer;
      }
      // lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
        docker-image = pkgs.dockerTools.buildLayeredImage {
          name = mediaviewer.pname;
          tag = mediaviewer.version;
          contents = [
            pkgs.cacert
            (pkgs.dockerTools.fakeNss.override {
              extraPasswdLines = ["mediaviewer:x:1000:1000:MediaViewer:/var/lib/mediaviewer:/noshell"];
              extraGroupLines = ["mediaviewer:x:1000:"];
            })
          ];
          fakeRootCommands = ''
            mkdir -p var/lib/mediaviewer tmp
            chown 1000:1000 var/lib/mediaviewer
            chmod 1777 tmp
          '';
          config = {
            Cmd = ["${mediaviewer}/bin/mediaviewer"];
            Env = [
              "PATH=${lib.makeBinPath [mediaviewer pkgs.coreutils]}"
              "HOME=/var/lib/mediaviewer"
              "XDG_STATE_HOME=/var/lib"
            ];
            User = "1000:1000";
            ExposedPorts."9000/tcp" = {};
          };
        };
      });

    checks = forAllSystems (system: {
      pre-commit-check = git-hooks.lib.${system}.run {
        src = ./.;
        hooks = {
          alejandra.enable = true;
          check-merge-conflicts.enable = true;
          check-added-large-files.enable = true;
          check-toml.enable = true;
          check-yaml.enable = true;
          detect-private-keys.enable = true;
          ripsecrets.enable = true;
          ruff.enable = true;
          ruff-format.enable = true;
          trim-trailing-whitespace.enable = true;
          yamlfmt.enable = true;
          prettier = {
            enable = true;
            files = "\\.js$";
            excludes = [
              "mediaviewer/static/passwordless/passwordless.v1.1.0.umd.min.js"
            ];
          };
          djlint = {
            enable = true;
            files = "\\.html$";
            stages = ["pre-commit"];
            pass_filenames = true;
            entry = "${nixpkgs.legacyPackages.${system}.djlint}/bin/djlint --reformat";
          };
          bandit = {
            enable = true;
            name = "bandit-security-checks";
            entry = "${nixpkgs.legacyPackages.${system}.bandit}/bin/bandit -c ./pyproject.toml";
            files = "\\.py$";
            stages = ["pre-commit"];
            pass_filenames = true;
          };
        };
      };
    });
  };
}
