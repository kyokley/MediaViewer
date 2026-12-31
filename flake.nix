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
      bandit = pkgs.writeShellApplication {
        name = "bandit";
        text = ''
          exec ${lib.getExe' pkgs.bandit "bandit"} -x mediaviewer/tests \
            -r mediaviewer mysite manage.py gunicorn.conf.py pdbrc.py "$@"
        '';
      };
      tests = pkgs.writeShellApplication {
        name = "tests";
        runtimeInputs = [pkgs.coreutils pkgs.docker-compose pkgs.uv];
        text = ''
          case "$*" in
            ""|check-migrations|pytest) ;;
            *)
              echo "Usage: tests [check-migrations|pytest]" >&2
              exit 2
              ;;
          esac

          export MV_LOG_DIR="''${MV_LOG_DIR:-$PWD/logs}"
          mkdir -p -- "$MV_LOG_DIR"

          docker-compose up -d --wait postgres
          export DJANGO_SETTINGS_MODULE=mysite.docker_settings
          export MV_DB_HOST=127.0.0.1
          export SKIP_LOADING_TVDB_CONFIG=1
          run=(uv run --locked --python ${pkgs.python314}/bin/python3.14)

          check_migrations() {
            "''${run[@]}" python manage.py makemigrations --check
          }

          run_pytest() {
            "''${run[@]}" pytest -n 4 mediaviewer
          }

          case "$*" in
            check-migrations) check_migrations ;;
            pytest) run_pytest ;;
            *)
              check_migrations
              run_pytest
              exec ${lib.getExe bandit}
              ;;
          esac
        '';
      };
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
        npmDepsHash = "sha256-wC+RkhFKS+BfqvJmv7Z4iTWmgFnXHUGTwugGeKZkZw8=";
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
          lockPackages = (fromTOML (builtins.readFile ./uv.lock)).package;
          lockedPackage = name: lib.findFirst (package: package.name == name) null lockPackages;
          # Keep application-only pins from rebuilding the nixpkgs Python package set.
          fromLock = name: dependencies: let
            package = lockedPackage name;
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
          # WebAuthn 2.x requires cbor2 < 6, while nixpkgs ships cbor2 6.x.
          cbor2ForWebauthn = let
            package = lockedPackage "cbor2";
          in
            ps.buildPythonPackage {
              pname = "cbor2";
              inherit (package) version;
              pyproject = true;
              src = pkgs.fetchurl {
                inherit (package.sdist) url hash;
              };
              build-system = [ps.setuptools ps.setuptools-scm];
              pythonImportsCheck = ["cbor2"];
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
              (fromLock "webauthn" [cbor2ForWebauthn cryptography pyasn1 pyasn1-modules pyopenssl])
            ]
            ++ lib.optionals withDevDependencies [
              (fromLock "django-debug-toolbar" [django sqlparse])
              (fromLock "django-silk" [django (fromLock "gprof2dot" []) sqlparse])
              (fromLock "pdbpp" [
                (fromLock "fancycompleter" [])
                (fromLock "pygments" [])
              ])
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
      mediaviewer-prod = mkMediaviewer (pythonFor false);
      mkDocker = mvPkg:
        pkgs.dockerTools.buildLayeredImage {
          name = "kyokley/${mvPkg.pname}";
          tag = mvPkg.version;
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
            Cmd = ["${mvPkg}/bin/mediaviewer"];
            Env = [
              "PATH=${lib.makeBinPath [mvPkg pkgs.coreutils]}"
              "HOME=/var/lib/mediaviewer"
              "XDG_STATE_HOME=/var/lib"
            ];
            User = "1000:1000";
            ExposedPorts."9000/tcp" = {};
          };
        };
    in
      {
        inherit bandit tests mediaviewer mediaviewer-prod;
        default = mediaviewer;
      }
      // lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
        dev-image = mkDocker mediaviewer;
        prod-image = mkDocker mediaviewer-prod;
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
