import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Painel de Automação Instagram → WhatsApp',
  description: 'Painel pessoal: monitore @ do Instagram, baixe vídeos e poste automaticamente nos seus grupos de WhatsApp.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
