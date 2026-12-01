import type { DepartmentInfo } from '@client/src/components/business-ui/department-select/types';

export type { DepartmentInfo };

export interface SearchDepartmentsParams {
  query?: string;
  pageSize?: number;
}

export interface SearchDepartmentsResponse {
  data: {
    departmentList: DepartmentInfo[];
  };
}

export async function searchDepartments(
  _params: SearchDepartmentsParams,
): Promise<SearchDepartmentsResponse> {
  return { data: { departmentList: [] } };
}
