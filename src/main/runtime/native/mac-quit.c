// The Electron main loop has stopped by the time Chromium joins its worker
// pool. A JS timer cannot help a runnable background worker at that point.
// Use only in the main process, after Studio has finished its own shutdown.
#include <dispatch/dispatch.h>
#include <mach/mach.h>
#include <node_api.h>
#include <pthread.h>
#include <pthread/qos.h>
#include <string.h>

static dispatch_queue_t quit_queue(void) {
  return dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
}

static void help_worker(thread_t port) {
  thread_extended_info_data_t info = {0};
  mach_msg_type_number_t size = THREAD_EXTENDED_INFO_COUNT;
  if (thread_info(port, THREAD_EXTENDED_INFO, (thread_info_t)&info, &size) != KERN_SUCCESS ||
      info.pth_run_state != TH_STATE_RUNNING || info.pth_curpri > 4) return;

  // A worker can be descheduled inside pthread_set_qos_class_self_np,
  // before it has set its name. Exclude other named threads and sleepers.
  if (info.pth_name[0] && strncmp(info.pth_name, "ThreadPool", 10) != 0) return;
  pthread_t worker = pthread_from_mach_thread_np(port);
  if (!worker) return;
  pthread_override_t token =
      pthread_override_qos_class_start_np(worker, QOS_CLASS_USER_INITIATED, 0);
  if (!token) return;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), quit_queue(), ^{
    pthread_override_qos_class_end_np(token);
  });
}

static void check_workers(unsigned remaining) {
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC), quit_queue(), ^{
    thread_act_array_t threads = NULL;
    mach_msg_type_number_t count = 0;
    if (task_threads(mach_task_self(), &threads, &count) != KERN_SUCCESS) return;
    for (mach_msg_type_number_t i = 0; i < count; ++i) {
      help_worker(threads[i]);
      mach_port_deallocate(mach_task_self(), threads[i]);
    }
    vm_deallocate(mach_task_self(), (vm_address_t)threads, count * sizeof(*threads));
    if (remaining > 1) check_workers(remaining - 1);
  });
}

// No references to Node, V8 or Electron may survive the module initialization.
NAPI_MODULE_INIT() {
  (void)env;
  check_workers(12);
  return exports;
}
