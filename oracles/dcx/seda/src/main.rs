mod construction;
mod execution;
mod replay;
mod source_probe;
mod tally;

use seda_sdk_rs::{oracle_program, Process};
use serde::Deserialize;

#[oracle_program]
impl Dcx {
    fn execute() {
        let input = Process::get_inputs();
        finish(match mode(&input) {
            Some(construction::MODE) => construction::execute(&input),
            Some("source_probe") => source_probe::run(&input),
            _ => execution::execute(&input),
        });
    }

    fn tally() {
        finish(tally::tally());
    }
}

#[derive(Deserialize)]
struct RequestMode<'a> {
    mode: &'a str,
}

fn mode(input: &[u8]) -> Option<&str> {
    serde_json::from_slice::<RequestMode<'_>>(input)
        .ok()
        .map(|request| request.mode)
}

fn finish(result: Result<Vec<u8>, String>) -> ! {
    match result {
        Ok(bytes) => Process::success(&bytes),
        Err(message) => Process::error(message.as_bytes()),
    }
}
