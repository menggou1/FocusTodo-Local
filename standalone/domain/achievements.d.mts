export const achievementCatalog: readonly {
    id: string;
    metric: 'seconds' | 'tasks' | 'days' | 'login';
    target: number;
    reward: number;
    tier: 'bronze' | 'silver' | 'gold';
    name: string;
    description: string;
}[];
