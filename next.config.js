/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  images: { remotePatterns: [{ protocol: 'https', hostname: '**' }] },
  // Baileys (WhatsApp) precisa carregar um arquivo WASM (baileys-core)
  // que fica ao lado do pacote em node_modules — se o webpack empacotar
  // a lib, o caminho do WASM quebra e o build falha. Como pacote externo,
  // ele é carregado em runtime a partir de node_modules, com o WASM no
  // lugar certo.
  experimental: {
    serverComponentsExternalPackages: [
      '@whiskeysockets/baileys',
      'baileys-core',
      '@whiskeysockets/baileys-core',
      'pino',
      'ws',
    ],
  },
};
module.exports = nextConfig;
