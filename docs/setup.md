# Setup by system

What to install before the commands of the [README](../README.md#setup).

## macOS

1. Install Node.js 26, for example with [nvm](https://github.com/nvm-sh/nvm): `nvm install 26`.
2. Install a Docker engine. Docker Desktop needs no further setup. Colima also works:

```bash
brew install colima docker docker-compose
colima start
```

If `docker compose` is not found, follow the note that Homebrew prints after installing `docker-compose`.

**Colima only:** the integration tests start their own containers and must find Colima. Set this in your own shell, for example in `~/.zshrc`, not in the repository:

```bash
export DOCKER_HOST=unix://${HOME}/.colima/default/docker.sock
export TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock
export NODE_OPTIONS=--dns-result-order=ipv4first   # only if connections are refused: Colima has no IPv6
```

Colima can take a few seconds to forward the port of a new container, so a first connection may fail.

## Windows with WSL2

1. Install WSL2 with Ubuntu: `wsl --install` in PowerShell, then restart Windows.
2. Install Docker Desktop and enable its WSL integration for Ubuntu. Docker Engine inside Ubuntu also works.
3. Run everything else in the **Ubuntu** terminal, and install Node.js 26 there with nvm.
4. Clone the repository into the Linux file system, such as `~/tomato-live`, not under `/mnt/c`. Files under `/mnt/c` are slow, and `npm run dev` may not notice changes there.

## Separate Docker settings (optional)

If this computer also uses Docker for other work, such as with a private registry, give this project its own Docker settings folder:

```bash
export DOCKER_CONFIG=${HOME}/.docker-tomato-live
```

Nothing in the repository depends on this folder.
