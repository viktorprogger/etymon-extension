<?php

interface AdapterInterface {
    public function push($job);
    public function subscribe($callback);
}

class SynchronousAdapter implements AdapterInterface {
    public function push($job) {
        // implementation
    }
    
    public function subscribe($callback) {
        // implementation
    }
}
