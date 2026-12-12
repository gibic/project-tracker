import * as migration_20261022_143807_initial from './20261022_143807_initial';
import * as migration_20261105_105231_add_user_api_keys from './20261105_105231_add_user_api_keys';
import * as migration_20261105_110738_add_oauth from './20261105_110738_add_oauth';
import * as migration_20261115_111646_add_task_recurrence from './20261115_111646_add_task_recurrence';
import * as migration_20261115_112652_add_search from './20261115_112652_add_search';
import * as migration_20261115_130500_add_task_checklist from './20261115_130500_add_task_checklist';
import * as migration_20261116_150138_add_task_board_indexes from './20261116_150138_add_task_board_indexes';
import * as migration_20261212_025530_add_task_review_status from './20261212_025530_add_task_review_status';
import * as migration_20261212_032812_add_task_brief_fields from './20261212_032812_add_task_brief_fields';
import * as migration_20261212_042125_add_task_pull_requests from './20261212_042125_add_task_pull_requests';
import * as migration_20261212_065646_add_oauth_used_tokens from './20261212_065646_add_oauth_used_tokens';
import * as migration_20261212_085550_add_task_blockers from './20261212_085550_add_task_blockers';

export const migrations = [
  {
    up: migration_20261022_143807_initial.up,
    down: migration_20261022_143807_initial.down,
    name: '20261022_143807_initial',
  },
  {
    up: migration_20261105_105231_add_user_api_keys.up,
    down: migration_20261105_105231_add_user_api_keys.down,
    name: '20261105_105231_add_user_api_keys',
  },
  {
    up: migration_20261105_110738_add_oauth.up,
    down: migration_20261105_110738_add_oauth.down,
    name: '20261105_110738_add_oauth',
  },
  {
    up: migration_20261115_111646_add_task_recurrence.up,
    down: migration_20261115_111646_add_task_recurrence.down,
    name: '20261115_111646_add_task_recurrence',
  },
  {
    up: migration_20261115_112652_add_search.up,
    down: migration_20261115_112652_add_search.down,
    name: '20261115_112652_add_search',
  },
  {
    up: migration_20261115_130500_add_task_checklist.up,
    down: migration_20261115_130500_add_task_checklist.down,
    name: '20261115_130500_add_task_checklist',
  },
  {
    up: migration_20261116_150138_add_task_board_indexes.up,
    down: migration_20261116_150138_add_task_board_indexes.down,
    name: '20261116_150138_add_task_board_indexes',
  },
  {
    up: migration_20261212_025530_add_task_review_status.up,
    down: migration_20261212_025530_add_task_review_status.down,
    name: '20261212_025530_add_task_review_status',
  },
  {
    up: migration_20261212_032812_add_task_brief_fields.up,
    down: migration_20261212_032812_add_task_brief_fields.down,
    name: '20261212_032812_add_task_brief_fields',
  },
  {
    up: migration_20261212_042125_add_task_pull_requests.up,
    down: migration_20261212_042125_add_task_pull_requests.down,
    name: '20261212_042125_add_task_pull_requests',
  },
  {
    up: migration_20261212_065646_add_oauth_used_tokens.up,
    down: migration_20261212_065646_add_oauth_used_tokens.down,
    name: '20261212_065646_add_oauth_used_tokens',
  },
  {
    up: migration_20261212_085550_add_task_blockers.up,
    down: migration_20261212_085550_add_task_blockers.down,
    name: '20261212_085550_add_task_blockers'
  },
];
