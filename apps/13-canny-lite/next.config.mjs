/** @type {import('next').NextConfig} */
const nextConfig = {
  // better-sqlite3 is a native addon. Without this Next tries to bundle the
  // .node binary and the build succeeds while the server fails at runtime with
  // "Module did not self-register" -- a failure that looks like a code bug.
  serverExternalPackages: ["better-sqlite3"],
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
