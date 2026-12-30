{
  pkgs,
  lib,
  config,
  inputs,
  ...
}: {
  cachix = {
    pull = ["horus"];
  };

  # https://devenv.sh/basics/
  env = {
    GREET = "MV";
    PYTHONDONTWRITEBYTECODE = 1;
  };

  # https://devenv.sh/packages/
  packages = [
    pkgs.postgresql
  ];

  # https://devenv.sh/scripts/
  scripts = let
    mkBuild = devOrProd: ''
      set -x

      image="$("${pkgs.nix}/bin/nix" build .#${devOrProd}-image --no-link --print-out-paths)" || exit
      ${pkgs.docker}/bin/docker load --input "$image"
    '';
  in {
    help.exec = ''
      echo Scripts
      devenv info | awk /scripts/ RS="\n\n" ORS="\n\n" | tail -n "+2" | sort | awk '{$3=""; print $0}'
    '';
    runtests.exec = "${pkgs.nix}/bin/nix run --no-update-lock-file .#tests";
    touch-history.exec = "touch .mv.history";
    build.exec = mkBuild "prod";
    build-dev.exec = mkBuild "dev";
    pytest.exec = "${pkgs.nix}/bin/nix run --no-update-lock-file .#tests -- pytest";
    shell.exec = ''
      ${pkgs.docker}/bin/docker compose run --rm mediaviewer bash
    '';
    down.exec = ''
      ${pkgs.docker}/bin/docker compose down --remove-orphans
    '';
    up.exec = ''
      ${pkgs.docker}/bin/docker compose up
    '';
    clear.exec = ''
      ${pkgs.docker}/bin/docker compose down --remove-orphans -v
    '';
  };

  enterShell = ''
    echo
    ${pkgs.figlet}/bin/figlet -f slant MediaViewer | ${pkgs.lolcat}/bin/lolcat
    echo
  '';

  # https://devenv.sh/tests/
  enterTest = ''
    ${pkgs.nix}/bin/nix run --no-update-lock-file .#tests
  '';

  # https://devenv.sh/services/
  # services.postgres.enable = true;

  # https://devenv.sh/languages/
  # languages.nix.enable = true;
  languages = {
    python = {
      enable = true;
      version = "3.14";
      uv = {
        enable = true;
      };
    };
    javascript = {
      enable = true;
      npm.enable = true;
    };
  };
  tasks."mv:format" = {
    exec = ''
      ${pkgs.nix}/bin/nix flake check --print-build-logs
    '';
  };

  # https://devenv.sh/processes/
  # processes.ping.exec = "ping example.com";

  # See full reference at https://devenv.sh/reference/options/
}
