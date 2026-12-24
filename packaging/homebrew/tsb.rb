class Tsb < Formula
  desc "Native TypeScript compiler written in Blood"
  homepage "https://github.com/anomalyco/tsb"
  version "0.1.0"
  license "Apache-2.0"

  on_macos do
    on_arm do
      url "https://github.com/anomalyco/tsb/releases/download/v#{version}/tsb-#{version}-darwin-arm64.tar.gz"
      sha256 "REPLACE_WITH_DARWIN_ARM64_SHA256"
    end
    on_intel do
      url "https://github.com/anomalyco/tsb/releases/download/v#{version}/tsb-#{version}-darwin-x64.tar.gz"
      sha256 "REPLACE_WITH_DARWIN_X64_SHA256"
    end
  end

  on_linux do
    on_intel do
      url "https://github.com/anomalyco/tsb/releases/download/v#{version}/tsb-#{version}-linux-x64.tar.gz"
      sha256 "REPLACE_WITH_LINUX_X64_SHA256"
    end
    on_arm do
      url "https://github.com/anomalyco/tsb/releases/download/v#{version}/tsb-#{version}-linux-arm64.tar.gz"
      sha256 "REPLACE_WITH_LINUX_ARM64_SHA256"
    end
  end

  def install
    libexec.install "bin", "lib", "share"
    bin.install_symlink libexec/"bin/tsb"
  end

  test do
    assert_match "tsb #{version}", shell_output("#{bin}/tsb --version")
    (testpath/"hello.ts").write("export const answer: number = 42;\n")
    assert_match "export const answer = 42;", shell_output("#{bin}/tsb --transpile #{testpath}/hello.ts")
  end
end
