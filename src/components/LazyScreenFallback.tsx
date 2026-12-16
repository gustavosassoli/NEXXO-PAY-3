import React, { useEffect } from 'react';

/**
 * Fallback discreto para React.lazy/Suspense.
 * Não pisca: mantém o layout estável com altura mínima e skeleton sutil.
 * Sem spinner animado que cause reflow visual.
 */
export const LazyScreenFallback: React.FC = () => {
  // Injetar keyframes CSS uma vez
  useEffect(() => {
    const style = document.createElement('style');
    style.textContent = `
      @keyframes spin {
        to { transform: rotate(360deg); }
      }
    `;
    document.head.appendChild(style);
    return () => {
      document.head.removeChild(style);
    };
  }, []);

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'var(--surface)',
        color: 'var(--muted)',
      }}
      role="status"
      aria-label="Carregando tela"
    >
      <div
        style={{
          width: '32px',
          height: '32px',
          border: '2px solid var(--line)',
          borderTopColor: 'var(--accent)',
          borderRadius: '50%',
          animation: 'spin 1s linear infinite',
          marginBottom: '12px',
        }}
      />
      <span style={{ fontSize: 'max(var(--min-text), 13px)', fontWeight: 500 }}>
        Carregando...
      </span>
    </div>
  );
};

/**
 * Fallback ultra-leve para telas que já têm estrutura (ex: dentro de Suspense boundary aninhado).
 * Apenas mantém o espaço sem adicionar elementos visuais extras.
 */
export const LazyMinimalFallback: React.FC = () => (
  <div
    style={{
      minHeight: '200px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      color: 'var(--muted)',
      fontSize: 'max(var(--min-text), 13px)',
    }}
    role="status"
    aria-label="Carregando..."
  >
    Carregando...
  </div>
);