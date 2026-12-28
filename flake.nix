{
  description = "flesh — dynamic A2UI agent orchestrator in Blood (multi-device GPU + Web)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});

      mkLinuxFhs = pkgs:
        let
          # Materialize real (non-symlink) headers for the FHS container so tools
          # that validate realpath() under /usr/include work cleanly on NixOS.
          fhsHeaders = pkgs.runCommand "flesh-fhs-headers" {} ''
            mkdir -p "$out/include" "$out/clang-include"
            copy_dir() {
              if [ -d "$1" ]; then
                cp -rL "$1"/. "$2"/
                chmod -R u+w "$2"
              fi
            }
            copy_dir "${pkgs.glibc.dev}/include" "$out/include"
            copy_dir "${pkgs.linuxHeaders}/include" "$out/include"
            copy_dir "${pkgs.lib.getDev pkgs.wgpu-native}/include" "$out/include"
            copy_dir "${pkgs.lib.getDev pkgs.wayland}/include" "$out/include"
            copy_dir "${pkgs.lib.getDev pkgs.libxkbcommon}/include" "$out/include"
            copy_dir "${pkgs.lib.getDev pkgs.libxcb}/include" "$out/include"
            copy_dir "${pkgs.lib.getDev pkgs.freetype}/include" "$out/include"
            copy_dir "${pkgs.lib.getDev pkgs.harfbuzz}/include" "$out/include"
            copy_dir "${pkgs.lib.getDev pkgs.fontconfig}/include" "$out/include"
            copy_dir "${pkgs.lib.getDev pkgs.dbus}/include" "$out/include"
            copy_dir "${pkgs.lib.getLib pkgs.dbus}/lib/dbus-1.0/include" "$out/include/dbus-1.0"
            copy_dir "${pkgs.llvmPackages.clang-unwrapped.lib}/lib/clang/21/include" "$out/clang-include"
          '';

          fhsBloodCc = pkgs.writeShellScriptBin "blood-cc" ''
            for arg in "$@"; do
              case "$arg" in
                *wasm32*)
                  exec /usr/bin/clang -resource-dir /usr/lib/clang/21 "$@"
                  ;;
              esac
            done
            # `blood test` forbids inline assembly, which the Linux window library needs
            args=()
            for arg in "$@"; do
              [ "$arg" = -fno-gnu-inline-asm ] || args+=("$arg")
            done
            exec /usr/bin/clang \
              -resource-dir /usr/lib/clang/21 \
              -Wno-unused-command-line-argument \
              -DUI_LINUX_HAS_WGPU=1 \
              -I/usr/include/dbus-1.0 \
              -L/usr/lib \
              -Wl,--dynamic-linker=${pkgs.glibc}/lib/ld-linux-x86-64.so.2 \
              -Wl,-rpath,${pkgs.glibc}/lib:${pkgs.gcc.cc.lib}/lib:/usr/lib \
              "''${args[@]}"
          '';
        in
        pkgs.buildFHSEnv {
          name = "flesh-env";
          runScript = "bash";
          extraOutputsToInstall = [ "dev" "lib" "out" ];
          extraBwrapArgs = [
            "--ro-bind" "${fhsHeaders}/include" "/usr/include"
            "--ro-bind" "${fhsHeaders}/clang-include" "/usr/lib/clang/21/include"
          ];
          targetPkgs = p: [
            p.llvmPackages.clang-unwrapped
            p.llvmPackages.lld
            p.llvmPackages.compiler-rt
            p.binutils-unwrapped
            p.glibc
            p.glibc.dev
            p.gcc.cc
            p.gcc.cc.lib
            p.pkg-config
            p.nodejs
            p.openssl
            p.wgpu-native
            p.wayland
            p.libxkbcommon
            p.libxcb
            p.freetype
            p.harfbuzz
            p.fontconfig
            p.dbus
            p.vulkan-loader
            p.libGL
            p.mesa
            fhsBloodCc
          ];
          profile = ''
            export PATH="$HOME/.blood/bin:/usr/bin:$PATH"
            export BLOOD_CC="blood-cc"
            export LD_LIBRARY_PATH="/usr/lib:/run/opengl-driver/lib''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
          '';
        };
    in
    {
      packages = forAllSystems (pkgs:
        pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
          fhs = mkLinuxFhs pkgs;
        });

      devShells = forAllSystems (pkgs: {
        default = if pkgs.stdenv.hostPlatform.isLinux then
          (mkLinuxFhs pkgs).env
        else
          pkgs.mkShell {
            packages = [ pkgs.clang pkgs.lld pkgs.nodejs ];
            shellHook = ''
              export PATH="$HOME/.blood/bin:$PATH"
            '';
          };
      } // pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
        linux-shell = pkgs.mkShell {
          nativeBuildInputs = with pkgs; [ cargo rustc rustfmt clippy pkg-config ];
          buildInputs = with pkgs; [ gtk4 webkitgtk_6_0 libsoup_3 glib-networking ];
          # GIO discovers its HTTPS backend at runtime, independently of RPATH.
          FLESH_GIO_MODULES = "${pkgs.glib-networking}/lib/gio/modules";
        };
      });
    };
}
