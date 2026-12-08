import type { TodoItemType } from "../../types";
import type { SearchNavigationTarget } from "../../search/types";

export interface ModalConfig {
  isOpen: boolean;
  type: 'danger' | 'warning' | 'info';
  title: string;
  message: string;
  onConfirm: () => void;
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface TodoItemProps {
  item: TodoItemType;
  showCheckboxes: boolean;
  sortCheckedToBottom: boolean;
  categoryId?: string;
  focusInputId: string | null;
  setFocusInputId: (id: string | null) => void;
  searchTarget?: SearchNavigationTarget | null;
  openDropdownId: string | null;
  onUpdateTodo: (todoId: string, mutation: (item: TodoItemType) => Partial<TodoItemType>) => void;
  onDeleteTodo: (todoId: string) => void;
  onAddTodoAfter: (categoryId: string, todoId: string) => void;
  setOpenDropdownId: (id: string | null) => void;
  /** Opens the "Move to ..." destination picker for this task. */
  onMoveTodo: (todoId: string) => void;
  onPasteTodoLines: (
    todoId: string,
    categoryId: string,
    titles: string[]
  ) => void;
}
