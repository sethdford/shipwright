# A git that Shipwright can use (2.40 or newer) for the many task images that are Debian 12, which has 2.39.
FROM debian:12-slim AS build
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends gcc make libc6-dev zlib1g-dev xz-utils
# The checksum makes the mirrors equal; `bundle.ts` takes the next one when a mirror does not answer.
ARG MIRROR=https://mirrors.edge.kernel.org
ADD --checksum=sha256:3cd8fee86f69a949cb610fee8cd9264e6873d07fa58411f6060b3d62729ed7c5 ${MIRROR}/pub/software/scm/git/git-2.52.0.tar.xz /git.tar.xz
RUN tar -xf /git.tar.xz && make -s -C git-2.52.0 -j4 prefix=/opt/shipwright-bench/git \
    NO_OPENSSL=1 NO_CURL=1 NO_EXPAT=1 NO_GETTEXT=1 NO_PERL=1 NO_PYTHON=1 NO_TCLTK=1 \
    CFLAGS=-O2 INSTALL_SYMLINKS=1 install
FROM scratch
COPY --from=build /opt/shipwright-bench/git /git
