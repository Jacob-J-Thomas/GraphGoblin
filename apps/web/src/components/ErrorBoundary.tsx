import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button, Notice } from './ui/index.js';

interface State {
  error: Error | undefined;
  /**
   * Rises with each Try again. A failure of the next attempt is a new occurrence, shown as a new
   * notice even when the user closed the last one.
   */
  attempt: number;
}

/**
 * Contains a rendering error to the screen that raised it: the navigation and the rest of the
 * shell keep working, and the user sees what failed instead of a blank page. Remount it (a `key`
 * per route) to clear the error when the user navigates elsewhere.
 *
 * What failed is an error notice (#626): it stays until the user closes it with its ×, and
 * closing removes only the notice. The error stays caught, and the screen is not rendered again
 * until the user chooses Try again, which stands beside the notice and stays once it is closed.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: undefined, attempt: 0 };

  static getDerivedStateFromError(error: Error): Pick<State, 'error'> {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('screen failed to render', error, info.componentStack);
  }

  private readonly retry = () => {
    this.setState(({ attempt }) => ({ error: undefined, attempt: attempt + 1 }));
  };

  override render(): ReactNode {
    const { error, attempt } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="mx-auto w-full max-w-[1240px] space-y-3 p-page">
        <Notice key={attempt} kind="error" title="This screen failed to render">
          {error.message}
        </Notice>
        <Button size="sm" variant="outline" onClick={this.retry}>
          Try again
        </Button>
      </div>
    );
  }
}
