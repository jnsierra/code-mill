import { Icon, type IconName } from './icons.js';
import { useTheme, type ThemeChoice } from './theme.js';

const OPTIONS: { value: ThemeChoice; label: string; icon: IconName }[] = [
  { value: 'system', label: 'Usar tema del sistema', icon: 'monitor' },
  { value: 'light', label: 'Tema claro', icon: 'sun' },
  { value: 'dark', label: 'Tema oscuro', icon: 'moon' },
];

/** Interruptor de tema: sistema, claro u oscuro. La elección queda en este navegador. */
export function ThemeSwitch() {
  const [theme, setTheme] = useTheme();
  return (
    <div className="segmented icon-only" role="group" aria-label="Tema">
      {OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-label={option.label}
          title={option.label}
          aria-pressed={theme === option.value}
          onClick={() => {
            setTheme(option.value);
          }}
        >
          <Icon name={option.icon} size={15} strokeWidth={1.8} />
        </button>
      ))}
    </div>
  );
}
