import { cn } from '@/lib/utils';
import { Platform, TextInput } from 'react-native';
import { DEFAULT_MAX_FONT_SIZE_MULTIPLIER } from '@/components/ui/text';

function Input({ className, ...props }: React.ComponentProps<typeof TextInput> & React.RefAttributes<TextInput>) {
  return (
    <TextInput
      maxFontSizeMultiplier={DEFAULT_MAX_FONT_SIZE_MULTIPLIER}
      className={cn(
        'dark:bg-input/30 border-input bg-card text-foreground flex h-12 w-full min-w-0 flex-row items-center rounded-2xl border px-4 py-1 text-[15px] leading-5',
        props.editable === false &&
        cn(
          'opacity-50',
          Platform.select({ web: 'disabled:pointer-events-none disabled:cursor-not-allowed' })
        ),
        Platform.select({
          web: cn(
            'placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground outline-none transition-[color,box-shadow] md:text-sm',
            'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]',
            'aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive'
          ),
          native: 'placeholder:text-muted-foreground/50',
        }),
        className
      )}
      {...props}
    />
  );
}

export { Input };
