# Homebrew formula for Shipwright
# Tap: sethdford/shipwright
# Install: brew install sethdford/shipwright/shipwright

class Shipwright < Formula
  desc "Self-verifying autonomous software factory with Z3 proofs, RefineAct guards, and SLSA receipts"
  homepage "https://sethdford.github.io/shipwright"
  version "20.0.1"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "https://github.com/sethdford/shipwright/releases/download/v#{version}/shipwright-darwin-arm64.tar.gz"
      sha256 "d9835055069df296e9d8da8ab3a48d178fbb4a92d4a7a34e7377612f379d70f9"
    else
      url "https://github.com/sethdford/shipwright/releases/download/v#{version}/shipwright-darwin-x86_64.tar.gz"
      sha256 "d9835055069df296e9d8da8ab3a48d178fbb4a92d4a7a34e7377612f379d70f9"
    end
  end

  on_linux do
    url "https://github.com/sethdford/shipwright/releases/download/v#{version}/shipwright-linux-x86_64.tar.gz"
    sha256 "d9835055069df296e9d8da8ab3a48d178fbb4a92d4a7a34e7377612f379d70f9"
  end

  depends_on "bash"
  depends_on "bun"
  depends_on "jq"
  depends_on "sqlite"
  depends_on "tmux"

  def install
    # The CLI's packages, among them the Claude binary for this machine. Releases up to 20.0.1 have no lockfile.
    locked = File.exist?("bun.lock") ? ["--frozen-lockfile"] : []
    system "bun", "install", "--production", "--ignore-scripts", *locked

    # The whole release keeps its layout under libexec: scripts/sw finds everything else beside itself.
    libexec.install Dir["*"], ".claude"
    %w[shipwright sw cct].each { |name| bin.install_symlink libexec/"scripts/sw" => name }

    bash_completion.install_symlink libexec/"completions/shipwright.bash" => "shipwright"
    zsh_completion.install_symlink libexec/"completions/_shipwright"
    fish_completion.install_symlink libexec/"completions/shipwright.fish"
  end

  def caveats
    <<~EOS
      Shipwright is installed. Its commands:

        shipwright <command>    Full name
        sw <command>            Short alias

      Quick start:

        shipwright init      # copies the templates to ~/.shipwright
        tmux new -s dev
        shipwright session my-feature --template feature-dev

      Shell completions have been installed for bash, zsh, and fish.

      Full docs: https://sethdford.github.io/shipwright
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/shipwright version")
    # A TypeScript command: it needs Bun and the packages, which `version` does not.
    assert_match "delivery", shell_output("#{bin}/sw capabilities --json")
    # Agents run this binary, and rewriting its library paths would break it.
    claude = Dir[libexec/"node_modules/@anthropic-ai/claude-agent-sdk-*/claude"].first
    assert_match(/\d+\.\d+/, shell_output("#{claude} --version"))
  end
end
