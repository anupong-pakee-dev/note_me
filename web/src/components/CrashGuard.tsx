import { Component, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Blossom } from './Blossom.tsx';

/** Instead of an empty page when something could not be loaded or shown. */
export function CrashScreen() {
  const { t } = useTranslation();
  return (
    <main className="crash" role="alert">
      <Blossom size={64} />
      <h1>{t('crash.title')}</h1>
      <p>{t('crash.body')}</p>
      <button type="button" className="btn primary" onClick={() => location.reload()}>
        {t('crash.reload')}
      </button>
    </main>
  );
}

/** Shows the CrashScreen for an error below it; going to another page (e.g. Back) tries again. */
export class CrashGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  private retry = () => {
    if (this.state.failed) this.setState({ failed: false });
  };

  componentDidMount() {
    window.addEventListener('popstate', this.retry);
  }

  componentWillUnmount() {
    window.removeEventListener('popstate', this.retry);
  }

  render() {
    return this.state.failed ? <CrashScreen /> : this.props.children;
  }
}
