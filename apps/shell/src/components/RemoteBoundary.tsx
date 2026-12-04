import { Button, Card } from '@techstore/ui';
import { Component, Suspense, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  name: string;
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Aísla un microfrontend: si su remoteEntry no responde o el remote lanza un error,
 * se muestra un fallback y el resto del Shell sigue funcionando.
 */
export class RemoteBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'microfrontend no disponible',
        remote: this.props.name,
        error: error.message,
        componentStack: info.componentStack,
      }),
    );
  }

  render() {
    if (this.state.error) {
      return (
        <div role="alert" data-testid="remote-fallback">
          <Card title={`${this.props.name} no está disponible`}>
            <p className="text-sm text-slate-600">
              No pudimos cargar este módulo en este momento. El resto de TechStore sigue
              funcionando; inténtalo de nuevo en unos segundos.
            </p>
            <Button className="mt-4" onClick={() => window.location.reload()}>
              Reintentar
            </Button>
          </Card>
        </div>
      );
    }
    return (
      <Suspense fallback={<p className="text-sm text-slate-500">Cargando {this.props.name}…</p>}>
        {this.props.children}
      </Suspense>
    );
  }
}
