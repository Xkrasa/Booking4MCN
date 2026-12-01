import { useMemo, useState, type FC } from 'react';
import { Ban, Check, ChevronsUpDown } from 'lucide-react';
import { Button } from '@client/src/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@client/src/components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@client/src/components/ui/command';
import { cn } from '@client/src/lib/utils';

export interface StreamerOptionItem {
  nickname: string;
  sphId: string;
}

interface StreamerComboboxProps {
  value: string;
  onNicknameChange: (v: string) => void;
  onPick: (nickname: string, sphId: string) => void;
  myStreamers: StreamerOptionItem[];
  hasAllAccess: boolean;
  onSearch: (keyword: string) => void;
  bannedSphSet?: Set<string>;
  bannedNameSet?: Set<string>;
  placeholder?: string;
  /** 下拉分组标题：调试组长是「组内主播」，全量搜索是「搜索结果」 */
  heading?: string;
}

/**
 * 可搜索主播选择框：一个输入框，输入即主播昵称，
 * 同时从下拉选择已存在的主播（选中自动填充昵称 + SphID）。
 * 普通运营在已加载的 myStreamers 中本地过滤；全量权限（管理员）触发服务端搜索。
 */
export const StreamerCombobox: FC<StreamerComboboxProps> = ({
  value,
  onNicknameChange,
  onPick,
  myStreamers,
  hasAllAccess,
  onSearch,
  bannedSphSet,
  bannedNameSet,
  placeholder,
  heading,
}) => {
  const [open, setOpen] = useState(false);
  const [localKw, setLocalKw] = useState('');

  // 管理员：输入变化触发服务端搜索（防抖在父组件处理）
  const handleInput = (v: string) => {
    onNicknameChange(v);
    setLocalKw(v);
    if (hasAllAccess) onSearch(v);
  };

  // 显示列表：管理员走服务端结果；普通运营在已加载中本地过滤
  const shown = useMemo(() => {
    if (hasAllAccess) return myStreamers;
    const kw = localKw.trim();
    if (!kw) return myStreamers;
    return myStreamers.filter(
      (s) =>
        (s.nickname ?? '').includes(kw) || (s.sphId ?? '').includes(kw),
    );
  }, [hasAllAccess, myStreamers, localKw]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="w-full justify-between font-normal"
        >
          {value ? (
            <span className="truncate">{value}</span>
          ) : (
            <span className="text-muted-foreground">
              {placeholder ?? '输入主播姓名，或从下拉选择'}
            </span>
          )}
          <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput
            value={value}
            onValueChange={handleInput}
            placeholder="输入主播姓名 / 搜索…"
          />
          <CommandList>
            <CommandEmpty>未找到匹配主播，可直接继续输入作为新主播昵称</CommandEmpty>
            {shown.length > 0 && (
              <CommandGroup heading={heading ?? (hasAllAccess ? '搜索结果' : '名下主播')}>
                {shown.map((s) => {
                  const isBanned = (bannedSphSet?.has(s.sphId)) || (bannedNameSet?.has(s.nickname));
                  return (
                    <CommandItem
                      key={s.sphId}
                      value={`${s.nickname}|${s.sphId}`}
                      onSelect={() => {
                        onPick(s.nickname, s.sphId);
                        setOpen(false);
                      }}
                      className="flex items-center justify-between"
                    >
                      <div className="flex items-center truncate">
                        <Check className={cn('mr-2 size-4 shrink-0', value === s.nickname ? 'opacity-100' : 'opacity-0')} />
                        <span className="font-medium text-foreground">{s.nickname}</span>
                        <span className="ml-2 text-xs font-mono text-muted-foreground truncate">{s.sphId}</span>
                      </div>
                      {isBanned && (
                        <span className="ml-2 inline-flex shrink-0 items-center gap-1 rounded bg-tone-danger-50 text-tone-danger-700 border border-tone-danger-200 px-1.5 py-0.5 text-xs font-semibold">
                          <Ban className="size-2.5" />
                          本月暂停
                        </span>
                      )}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
};
