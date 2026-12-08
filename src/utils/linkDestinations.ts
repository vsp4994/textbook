import { MAX_DEPTH, type Category, type TodoList } from '../types';

export interface LinkDestinationNode {
  id: string;
  title: string;
  depth: number;
  categoryId: string;
  breadcrumb: string[];
  categoryPath: string[];
  listId: string;
}

export interface LinkDestinationSection {
  listId: string;
  listTitle: string;
  nodes: LinkDestinationNode[];
}

const walkCategories = (
  categories: Category[],
  listId: string,
  breadcrumb: string[],
  categoryPath: string[],
  depth: number,
  nodes: LinkDestinationNode[]
): void => {
  for (const category of categories) {
    if (depth > MAX_DEPTH) return;

    const nextBreadcrumb = [...breadcrumb, category.title];
    nodes.push({
      id: category.id,
      title: category.title,
      depth,
      categoryId: category.id,
      breadcrumb: nextBreadcrumb,
      categoryPath: [...categoryPath, category.id],
      listId,
    });
    walkCategories(
      category.subcategories,
      listId,
      nextBreadcrumb,
      [...categoryPath, category.id],
      depth + 1,
      nodes
    );
  }
};

export const buildLinkDestinationSections = (
  lists: TodoList[]
): LinkDestinationSection[] =>
  lists.map((list) => {
    const nodes: LinkDestinationNode[] = [];
    walkCategories(list.categories, list.id, [], [], 1, nodes);
    return {
      listId: list.id,
      listTitle: list.title,
      nodes,
    };
  });
