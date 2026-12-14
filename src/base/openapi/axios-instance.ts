import axios, { type AxiosRequestConfig, type AxiosResponse } from 'axios';
import { validateResponse } from '@/mocks/validation/validator';
import { axiosResponseTransformer, stringifyWithBigInt } from '@/base/utils/jsonBigInt';
import { setupAuthInterceptor } from '@/base/auth/authInterceptor';

export const AXIOS_INSTANCE = axios.create({
  baseURL: '/v1',
  // Use custom JSON parser to handle int64 values without precision loss
  transformResponse: [axiosResponseTransformer],
  // Use custom JSON stringifier to convert string int64 values back to JSON numbers
  transformRequest: [
    (data: unknown) => {
      if (data && typeof data === 'object' && !(data instanceof Blob) && !(data instanceof FormData)) {
        return stringifyWithBigInt(data);
      }
      return data;
    },
  ],
});

// Add response interceptor to validate responses against OpenAPI schema
// Uses the same validation logic as MSW mocks
AXIOS_INSTANCE.interceptors.response.use(
  (response: AxiosResponse<unknown>) => {
    const { config, data } = response;
    const method = (config.method ?? 'GET').toUpperCase();
    // Build full URL path including baseURL for schema matching
    const baseURL = config.baseURL ?? '';
    const url = config.url ?? '';
    const fullUrl = baseURL + url;

    // Validate response body against OpenAPI schema
    if (data !== undefined && data !== null) {
      validateResponse(method, fullUrl, data);
    }

    return response;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Set up auth interceptor (no-op when VITE_AUTH_ENABLED !== 'true')
setupAuthInterceptor(AXIOS_INSTANCE);

/**
 * Sends the request through `AXIOS_INSTANCE` and gives the promise of its
 * response a `cancel` method, as react-query expects of the mutators.
 */
const cancellableRequest = <T>(
  config: AxiosRequestConfig,
  options?: AxiosRequestConfig
): Promise<AxiosResponse<T>> => {
  const source = axios.CancelToken.source();
  const promise = AXIOS_INSTANCE<T>({
    ...config,
    ...options,
    cancelToken: source.token,
  });

  // @ts-expect-error - cancel is added to promise
  promise.cancel = () => {
    source.cancel('Query was cancelled');
  };

  return promise;
};

/** Carries the `cancel` method of a request over to a promise derived from it */
const keepCancel = <T>(request: Promise<unknown>, derived: Promise<T>): Promise<T> => {
  // @ts-expect-error - cancel is added to promise
  derived.cancel = (request as { cancel: () => void }).cancel;
  return derived;
};

export const customInstance = <T>(
  config: AxiosRequestConfig,
  options?: AxiosRequestConfig
): Promise<T> => {
  const request = cancellableRequest<T>(config, options);
  return keepCancel(request, request.then(({ data }) => data));
};

/** A response body together with its HTTP status. */
export interface ResponseWithStatus<T> {
  data: T;
  status: number;
}

/**
 * Like `customInstance`, but resolves the status along with the body, for the
 * operations whose 2xx statuses mean different things (orval.config.mjs names
 * them). Error statuses still reject.
 */
export const customInstanceWithStatus = <T>(
  config: AxiosRequestConfig,
  options?: AxiosRequestConfig
): Promise<ResponseWithStatus<T>> => {
  const request = cancellableRequest<T>(config, options);
  return keepCancel(request, request.then(({ data, status }) => ({ data, status })));
};
